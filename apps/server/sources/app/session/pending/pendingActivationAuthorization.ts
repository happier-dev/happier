import type { SessionPeerWakeV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { readSessionStopHoldCauseV1, resolveGuestSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { isExternalSessionTakeoverRequiredV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { parsePersistedSessionOwnerMetadataEnvelopeV1 } from '@/app/session/metadata/sessionOwnerMetadataPersistence';
import { readAcceptedSessionTeamCredentialProviderModelBindingsInTx } from '@/app/teams/credentials/sessionBinding';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { z } from 'zod/mini';
import { PendingRequestedActionV1StoredSchema, type PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { ManagedWakeTargetV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { type PendingActivationAuthorizationV1, type PendingActivationFailureCodeV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import type { SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { WaitingRequesterStartV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { getActivePrismaRuntime } from '@/storage/db';
import { isEmbedVisitorStartRefusedInTx, mayGuestMessageAskForStartInTx, publishManagedWakeChangeInTx, readManagedPendingActivationHoldReasonInTx, resolveManagedWakeTargetInTx } from '@/app/machines/managed/managedWake';
import { projectManagedMachine } from '@/app/machines/managed/managedRows';
import type { AccountChangePublication } from '@/app/changes/markAccountChanged';
import { type InputStartSender, isCurrentSessionInputMachineTargetInTx, readCurrentCommittedSessionInputMachineTargetForSessionInTx, areCurrentSessionInputMachineTargetsInTx, readRetainedSessionMachineBinding, readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { readPlacementWaitingForRequesterSignInInTx } from '@/app/session/secretGrants/requesterSignInGrant';
import { readPendingSessionInputAdmission } from './pendingInputAdmission';
export { readPendingOwnerInputAdmission } from './pendingInputAdmission';
import { SESSION_ACCESS_SESSION_BATCH_SIZE, type EffectiveSessionAccess } from '@/app/session/access/sessionAccess';
import { PendingActivationFailureCodeV1Schema, PendingActivationFailureDetailsV1Schema,
    type PendingActivationFailureDetailsV1, type PendingActivationHoldReasonV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import type { PendingMessageRowRaw } from './mapPendingMessageRow';
import { ordinaryPendingMessageWhere } from './pendingQueueVisibility';

const StoredActivationFailureSchema = z.extend(PendingActivationFailureDetailsV1Schema, { failureCode: PendingActivationFailureCodeV1Schema });

let resolvedStoredManagedWakeTargetSchema: typeof ManagedWakeTargetV1Schema | null = null;
function getStoredManagedWakeTargetSchema(): typeof ManagedWakeTargetV1Schema {
    if (resolvedStoredManagedWakeTargetSchema === null) {
        const stored = createStoredReadSchema(ManagedWakeTargetV1Schema);
        void stored._zod;
        resolvedStoredManagedWakeTargetSchema = getResolvedLazyDefinitionValue(
            stored,
        ) as typeof ManagedWakeTargetV1Schema;
    }
    return resolvedStoredManagedWakeTargetSchema;
}

let resolvedStoredRequestedActionSchema: typeof PendingRequestedActionV1StoredSchema | null = null;
function getStoredRequestedActionSchema(): typeof PendingRequestedActionV1StoredSchema {
    if (resolvedStoredRequestedActionSchema === null) {
        void PendingRequestedActionV1StoredSchema._zod;
        resolvedStoredRequestedActionSchema = getResolvedLazyDefinitionValue(
            PendingRequestedActionV1StoredSchema,
        ) as typeof PendingRequestedActionV1StoredSchema;
    }
    return resolvedStoredRequestedActionSchema;
}

const ORDINARY_PENDING_REQUESTED_ACTION_KINDS = new Set(["enqueue", "steer_if_active", "steer_now", "send_now"]);

function parseStoredPendingRequestedActionFast(value: unknown): PendingRequestedActionV1 | null {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const proto = Object.getPrototypeOf(value);
        if (proto === Object.prototype || proto === null) {
            const record = value as Record<string, unknown>;
            if (record.v === 1 && typeof record.kind === "string" && ORDINARY_PENDING_REQUESTED_ACTION_KINDS.has(record.kind)) {
                let keyCount = 0;
                for (const _ in record) {
                    keyCount += 1;
                    if (keyCount > 2) break;
                }
                if (keyCount === 2) {
                    return record as PendingRequestedActionV1;
                }
            }
        }
    }
    const parsed = getStoredRequestedActionSchema().safeParse(value);
    return parsed.success ? parsed.data : null;
}
// The shared writer also serves MySQL's existing VARCHAR(191) column. Store
// closed diagnostic values without repeating object keys; never truncate facts.
const StoredActivationFailureTupleSchema = z.tuple([
    PendingActivationFailureCodeV1Schema,
    PendingActivationFailureDetailsV1Schema.shape.reason,
    z.nullable(PendingActivationFailureDetailsV1Schema.shape.spawnErrorCode),
    z.nullable(PendingActivationFailureDetailsV1Schema.shape.runtimeReason),
]);

function readStoredActivationFailure(value: unknown) {
    const code = PendingActivationFailureCodeV1Schema.safeParse(value);
    if (code.success) return { failureCode: code.data };
    if (typeof value !== 'string') return undefined;
    try {
        const stored: unknown = JSON.parse(value);
        const tuple = StoredActivationFailureTupleSchema.safeParse(stored);
        if (tuple.success) {
            const [failureCode, reason, spawnErrorCode, runtimeReason] = tuple.data;
            return { failureCode, reason,
                ...(spawnErrorCode != null ? { spawnErrorCode } : {}),
                ...(runtimeReason != null ? { runtimeReason } : {}) };
        }
        return StoredActivationFailureSchema.safeParse(stored).data;
    } catch { return undefined; }
}

/**
 * Read-only sibling projection; the predecessor's closed authorization envelope stays unchanged. A start that still
 * waits has details only when it was refused: the computer has to come on some other way, by its owner's press for one.
 */
export function mapPendingActivationFailureDetails(row: object): PendingActivationFailureDetailsV1 | undefined {
    if (!mapPendingActivationAuthorization(row)) return undefined;
    const failure = readStoredActivationFailure(Reflect.get(row, 'pendingActivationFailureCode'));
    if (!failure || !('reason' in failure)) return undefined;
    const { failureCode: _code, ...details } = failure;
    return details;
}

export type PendingActivationTarget = Readonly<{ accountId: string; requestId: string;
    machinePublication?: Readonly<{ target: SessionInputMachineTargetV1; custodianAccountId: string; requestedAt: number }>;
    managedControllerPublication?: Readonly<{ accountId: string; cursor: number }> }>;

export type PendingActivationPublicationTarget = Omit<PendingActivationTarget, 'managedControllerPublication'>
    & Readonly<{ managedControllerPublication?: AccountChangePublication }>;

/**
 * Cursor lock audience only. Include the target Machine's owner even before
 * enrollment: enrollment's mandatory publication locks this same custodian
 * before committing. This grants no Machine, Session or wake authority.
 * Normal activation admission revalidates the controller after Account locks.
 */
export async function readPendingActivationControllerAccountIdsInTx(
    tx: Tx,
    targetMachineId: string | undefined,
): Promise<readonly string[]> {
    if (!targetMachineId) return [];
    const machine = await tx.machine.findUnique({ where: { id: targetMachineId }, select: { accountId: true } });
    const enrollment = await tx.managedMachine.findUnique({
        where: { enrolledMachineId: targetMachineId }, select: { custodianAccountId: true },
    });
    return [...new Set([machine?.accountId, enrollment?.custodianAccountId]
        .filter((id): id is string => typeof id === 'string'))].sort();
}

const ACTIVATION_ELIGIBILITY_SELECT = {
    messageRole: true,
    status: true,
    deliveryState: true,
    providerAction: true,
    requestedAction: true,
    authorAccountId: true,
    inputAdmissionReceipt: true,
} as const;

export function shouldArmPendingActivationAuthorization(params: Readonly<{
    requestedAction: { kind: string };
    resumeWhenAvailable?: boolean;
}>): boolean {
    return params.requestedAction.kind !== 'reset_start' && (params.resumeWhenAvailable === true
        || (params.resumeWhenAvailable !== false
            && (params.requestedAction.kind === 'send_now' || params.requestedAction.kind === 'steer_now')));
}

/** Queue diagnostics use current admitted placement; they never create activation or block ordinary delivery. */
export async function readPendingActivationHoldReasonsInTx(tx: Tx, input: Readonly<{
    sessionId: string; actorAccountId: string; rows: readonly PendingMessageRowRaw[];
    /** An Embed's visitor reads the queue with the owner's Account, but learns nothing about the owner's computers. */
    forEmbedVisitor?: boolean;
}>): Promise<ReadonlyMap<string, PendingActivationHoldReasonV1>> {
    const holds = new Map<string, PendingActivationHoldReasonV1>();
    if (input.rows.length === 0) return holds;
    const session = await tx.session.findUnique({ where: { id: input.sessionId },
        select: withSessionContentSelect({ ...AUTHORIZATION_SELECT, id: true, runtimeMachineTarget: true,
            encryptionMode: true, archivedAt: true, createdAt: true }),
    }).then(decodeSessionStoredContent);
    if (!session || session.accountId !== input.actorAccountId) return holds;
    const activation = mapPendingActivationAuthorization(session);
    const waitingRequestId = activation?.status === 'waiting' ? activation.requestId : null;
    const targetGroups = new Map<string, {
        target: SessionInputMachineTargetV1;
        localIds: string[];
        resumeRequested: boolean;
        sender?: InputStartSender;
        failed: boolean;
    }>();
    for (const row of input.rows) {
        if (row.status !== 'queued' || row.targetExecutionRunId != null || row.deliveryState != null
            || row.providerAction != null) continue;
        const action = parseStoredPendingRequestedActionFast(row.requestedAction ?? { v: 1, kind: 'enqueue' });
        // An ordinary send can explicitly arm a start even if its action would not do so on its own.
        if (!action || !(row.localId === waitingRequestId
            || action.kind === 'enqueue' || shouldArmPendingActivationAuthorization({ requestedAction: action }))) continue;
        const receipt = readPendingSessionInputAdmission({ sessionId: input.sessionId, accountId: session.accountId,
            pending: { messageRole: typeof row.messageRole === 'string' ? row.messageRole : null,
                authorAccountId: row.authorAccountId, inputAdmissionReceipt: row.inputAdmissionReceipt } });
        if (!receipt?.admittedTarget) continue;
        const target = receipt.admittedTarget;
        const targetKey = JSON.stringify(target);
        let group = targetGroups.get(targetKey);
        if (!group) {
            group = { target, localIds: [], resumeRequested: false, failed: false };
            targetGroups.set(targetKey, group);
        }
        group.localIds.push(row.localId);
        if (activation?.managedWakeTargetV1 && row.localId === waitingRequestId) {
            group.resumeRequested = true;
            group.sender = receipt;
        }
        if (activation?.status === 'failed' && row.localId === activation.requestId) group.failed = true;
    }
    if (targetGroups.size === 0) return holds;
    const groups = [...targetGroups.values()];
    const currentFlags = await areCurrentSessionInputMachineTargetsInTx(tx, groups.map(group => group.target), {
        loadedSessions: new Map([[session.id, session]]),
    });
    const waitingForSignIn = !input.forEmbedVisitor && !session.active && activation?.status === 'waiting' && currentFlags.some(Boolean)
        ? await readPlacementWaitingForRequesterSignInInTx(tx, session) : null;
    for (let index = 0; index < groups.length; index += 1) {
        if (!currentFlags[index]) continue;
        const group = groups[index]!;
        // After a start that failed, or without one on its way, only a person goes on: a chat its owner stopped, for one.
        const reason = waitingForSignIn && isDeepStrictEqual(waitingForSignIn, group.target) ? SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1
            : input.forEmbedVisitor && (group.failed || !activation) && !session.active ? 'waits_for_person' as const
            : await readManagedPendingActivationHoldReasonInTx(tx, { actorAccountId: session.accountId,
                machineId: group.target.machineId, homeId: group.target.homeId, resumeRequested: group.resumeRequested,
                startRefused: session.pendingActivationFailureCode !== null,
                ...(input.forEmbedVisitor ? { forEmbedVisitor: { sender: group.sender } } : {}) });
        if (reason) {
            for (const localId of group.localIds) holds.set(localId, reason);
        }
    }
    return holds;
}

export const PENDING_ACTIVATION_ARMING_SESSION_SELECT = {
    accountId: true,
    active: true,
    runtimeActivityState: true,
    runtimeActivityObservedAt: true,
    lastActiveAt: true,
    pendingActivationRequestId: true,
    pendingActivationRequestedAt: true,
    pendingActivationStatus: true,
    pendingActivationManagedTarget: true,
} as const;

const AUTHORIZATION_SELECT = {
    ...PENDING_ACTIVATION_ARMING_SESSION_SELECT,
    pendingActivationFailureCode: true,
} as const;

function storeActivationFailure(failureCode: PendingActivationFailureCodeV1, details: PendingActivationFailureDetailsV1): string {
    return JSON.stringify(StoredActivationFailureTupleSchema.parse([
        failureCode, details.reason, details.spawnErrorCode ?? null, details.runtimeReason ?? null,
    ]));
}

function clearAuthorizationData() { return {
    pendingActivationRequestId: null,
    pendingActivationRequestedAt: null,
    pendingActivationStatus: null,
    pendingActivationFailureCode: null,
    pendingActivationManagedTarget: getActivePrismaRuntime().DbNull,
} as const; }

function nextRequestedAt(params: Readonly<{
    now: Date;
    lastActiveAt: Date;
    priorRequestedAt: Date | null;
}>): Date {
    return new Date(Math.max(
        params.now.getTime(),
        params.lastActiveAt.getTime() + 1,
        (params.priorRequestedAt?.getTime() ?? -1) + 1,
    ));
}

export function mapPendingActivationAuthorization(row: object): PendingActivationAuthorizationV1 | undefined {
    const value = row as Record<string, unknown>;
    const requestId = value.pendingActivationRequestId;
    const requestedAt = value.pendingActivationRequestedAt;
    const status = value.pendingActivationStatus;
    if (
        typeof requestId !== 'string'
        || !(requestedAt instanceof Date)
    ) return undefined;
    const target = getStoredManagedWakeTargetSchema().safeParse(value.pendingActivationManagedTarget);
    const managedWakeTargetV1 = target.success && target.data.origin.kind === 'session-input'
        && target.data.origin.pendingRequestId === requestId && target.data.origin.requestedAt === requestedAt.getTime()
        ? target.data : undefined;
    if (status === 'waiting') return { requestId, requestedAt: requestedAt.getTime(), status,
        ...(managedWakeTargetV1 ? { managedWakeTargetV1 } : {}) };
    const failure = readStoredActivationFailure(value.pendingActivationFailureCode);
    if (status === 'failed' && failure) {
        return {
            requestId,
            requestedAt: requestedAt.getTime(),
            status,
            failureCode: failure.failureCode,
            ...(managedWakeTargetV1 ? { managedWakeTargetV1 } : {}),
        };
    }
    return undefined;
}

/** This Pending receipt fact belongs to the exact activation, independent of the original sender. */
export function hasPresentOwnerStartRequest(receipt: unknown): boolean {
    return receipt !== null && typeof receipt === 'object'
        && 'startRequestedByPresentOwner' in receipt && receipt.startRequestedByPresentOwner === true;
}

/** Only called with the already-admitted exact detail row. Never opens encrypted owner content. */
export async function readPeerWakeInTx(tx: Tx, input: Readonly<{
    session: Parameters<typeof readCurrentCommittedSessionInputMachineTargetForSessionInTx>[1] & Readonly<{
        active: boolean; encryptionMode: string | null; metadataLayoutVersion: number; metadata: string; ownerMetadata: string | null;
    }>;
    ownerAccountMode: 'plain' | 'e2ee' | undefined;
}>): Promise<SessionPeerWakeV1 | undefined> {
    const { session, ownerAccountMode } = input;
    if (session.archivedAt !== null) return undefined;
    if (!session.active) {
        if (ownerAccountMode !== 'plain' || session.encryptionMode !== 'plain') return undefined;
        const envelope = parsePersistedSessionOwnerMetadataEnvelopeV1({ metadataLayoutVersion: session.metadataLayoutVersion,
            accountMode: ownerAccountMode, ownerMetadata: session.ownerMetadata });
        if (envelope?.t !== 'plain') return undefined;
        let metadata: ReturnType<typeof projectSessionOwnerCompatibilityViewV1>;
        try {
            metadata = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: JSON.parse(session.metadata), ownerMetadata: envelope.v });
        } catch {
            return undefined;
        }
        if (isExternalSessionTakeoverRequiredV1(metadata)) return undefined;
        const target = await readCurrentCommittedSessionInputMachineTargetForSessionInTx(tx, session);
        const machineAvailable = target !== undefined
            && await mayGuestMessageAskForStartInTx(tx, { ownerAccountId: session.accountId, machineId: target.machineId });
        const admission = resolveGuestSessionAutoResumeAdmissionV1({ metadata, archivedAt: session.archivedAt,
            machineAvailable, authorityAvailable: true, managedWakeAdmitted: false });
        if (admission === 'held_by_person' && readSessionStopHoldCauseV1(metadata) === 'held_by_person') return { kind: 'held_by_person' };
        if (admission !== 'eligible') return undefined;
    }
    const binding = (await readAcceptedSessionTeamCredentialProviderModelBindingsInTx(tx, [session.id])).get(session.id);
    return { kind: session.active ? 'running' : 'wakes_on_send',
        ...(binding?.status === 'fulfilled' && binding.value?.resourceId ? { payer: 'team_connection' as const } : {}) };
}

export async function armPendingActivationAuthorizationInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    requestId: string;
    targetExecutionRunId?: string | null;
    /** Access resolved for this mutation's credential in the same transaction. */
    currentAccess: Pick<EffectiveSessionAccess, 'accountId' | 'sessionId' | 'level'>;
    now?: Date;
    /** `false`: the sender starts Sessions themselves ("Never automatically"). */
    resumeWhenAvailable?: boolean;
    /** The Session's owner asks for this start themselves. It then starts the computer even for an Embed visitor's message. */
    askedByOwner?: boolean;
    /** The verified credential on an explicit request to deliver existing Pending input. */
    verifiedPresentAccountCredential?: true;
    /** An Embed's visitor, or a token with its own models or permission modes, asks through the owner's Account for a message that may be somebody else's. */
    askedWithLimitedAccess?: boolean;
    /** This transaction wrote the row from its own target admission while holding the placement's controller locks. */
    admittedInTransaction?: Readonly<{
        pending: Prisma.SessionPendingMessageGetPayload<{ select: typeof ACTIVATION_ELIGIBILITY_SELECT }>;
        session: Prisma.SessionGetPayload<{ select: typeof PENDING_ACTIVATION_ARMING_SESSION_SELECT }>;
    }>;
}>): Promise<(PendingActivationPublicationTarget & Readonly<{ authorization: PendingActivationAuthorizationV1 }>) | undefined> {
    if (params.currentAccess.sessionId !== params.sessionId) return undefined;
    const targetExecutionRunId = params.targetExecutionRunId ?? null;
    const eligible = params.admittedInTransaction?.pending ?? await params.tx.sessionPendingMessage.findUnique({
        where: { sessionId_localId: { sessionId: params.sessionId, localId: params.requestId }, targetExecutionRunId,
            AND: ordinaryPendingMessageWhere() },
        select: ACTIVATION_ELIGIBILITY_SELECT,
    });
    if (
        !eligible
        || eligible.messageRole !== 'user'
        || eligible.status !== 'queued'
        || eligible.deliveryState !== null
        || eligible.providerAction !== null
    ) return undefined;
    const requestedAction = parseStoredPendingRequestedActionFast(eligible.requestedAction);
    if (!requestedAction) return undefined;
    const resumeRequested = shouldArmPendingActivationAuthorization({
        requestedAction,
        resumeWhenAvailable: params.resumeWhenAvailable ?? (targetExecutionRunId !== null
            ? params.admittedInTransaction?.session.active === false : undefined),
    });
    // The sender of a new message sees a running Session and asks for no start. It still needs one
    // when a cloud computer is powering off, or already gone, under its own wake rule, or when the
    // runner's connection has ended.
    const enqueueSession = params.admittedInTransaction?.session;
    if (!resumeRequested && requestedAction.kind === 'reset_start') return undefined;
    const inputAdmissionReceipt = readStoredSessionInputAdmissionReceipt(eligible.inputAdmissionReceipt);
    if (
        !inputAdmissionReceipt
        || (inputAdmissionReceipt.issuer !== 'authenticatedAccount' && inputAdmissionReceipt.issuer !== 'authenticatedMachine')
    ) return undefined;
    // A publisher can close after its owner's App observed it running. The last activity
    // is not a timestamp for that close. The sender must expressly opt out when only queuing.
    const ownerSendAfterPublisherClosed = targetExecutionRunId === null && params.currentAccess.level === 'owner'
        && inputAdmissionReceipt.verifiedPresentUser === true && params.resumeWhenAvailable !== false
        && enqueueSession?.active === false && enqueueSession.runtimeActivityObservedAt !== null
        && (enqueueSession.runtimeActivityState === 'idle' || enqueueSession.runtimeActivityState === 'unknown');
    if (!resumeRequested && !enqueueSession?.active && !ownerSendAfterPublisherClosed) return undefined;
    if (!params.admittedInTransaction) {
        const controllerAccountIds = await readPendingActivationControllerAccountIdsInTx(
            params.tx, inputAdmissionReceipt.admittedTarget?.machineId,
        );
        await acquireSessionAccountCursorLocksInTx(params.tx, [params.sessionId], controllerAccountIds);
        const currentEligible = await params.tx.sessionPendingMessage.findUnique({
            where: { sessionId_localId: { sessionId: params.sessionId, localId: params.requestId }, targetExecutionRunId,
                AND: ordinaryPendingMessageWhere() },
            select: ACTIVATION_ELIGIBILITY_SELECT,
        });
        const currentControllerAccountIds = await readPendingActivationControllerAccountIdsInTx(
            params.tx, inputAdmissionReceipt.admittedTarget?.machineId,
        );
        // Standalone arming can wait on Accounts after reading the receipt. Rejoin
        // the complete admission with its current receipt instead of committing a
        // refusal from that stale eligible row or adding another Account later.
        if (!isDeepStrictEqual(eligible, currentEligible)
            || !isDeepStrictEqual(controllerAccountIds, currentControllerAccountIds)) {
            throw new TransactionReplayRequiredError('pending-activation-target-changed');
        }
    }
    const session = params.admittedInTransaction?.session ?? await params.tx.session.findUniqueOrThrow({
        where: { id: params.sessionId },
        select: PENDING_ACTIVATION_ARMING_SESSION_SELECT,
    });
    if (params.currentAccess.level === 'owner' && session.accountId !== params.currentAccess.accountId) return undefined;
    // An existing start brings the Run's queued inputs with it.
    if (targetExecutionRunId !== null && session.pendingActivationStatus === 'waiting'
        && session.pendingActivationRequestId !== params.requestId) return undefined;
    const ownerAdmission = readPendingSessionInputAdmission({ sessionId: params.sessionId, accountId: session.accountId, pending: eligible });
    if (!ownerAdmission) return undefined;
    // They ask only for a message sent that way. The owner's own message would end the owner's stop.
    if (params.askedWithLimitedAccess && params.currentAccess.level === 'owner'
        && !inputAdmissionReceipt.sentByEmbedVisitor && !inputAdmissionReceipt.callerInputConstraints) return undefined;
    const admittedTarget = ownerAdmission.admittedTarget;
    if (targetExecutionRunId !== null && !admittedTarget) return undefined;
    // Authorize once: the admitting transaction already decided this exact target.
    if (admittedTarget && !params.admittedInTransaction
        && !await isCurrentSessionInputMachineTargetInTx(params.tx, admittedTarget)) return undefined;
    const actorAccountId = session.accountId;
    const requestedAt = nextRequestedAt({
        now: params.now ?? new Date(),
        lastActiveAt: session.lastActiveAt,
        priorRequestedAt: session.pendingActivationRequestedAt,
    });
    const retained = getStoredManagedWakeTargetSchema().safeParse(session.pendingActivationManagedTarget);
    const priorTarget = retained.success && retained.data.origin.kind === 'session-input'
        && retained.data.origin.session.sessionId === params.sessionId && retained.data.origin.pendingRequestId === params.requestId
        && session.pendingActivationRequestId === params.requestId ? retained.data : undefined;
    const managedTarget = admittedTarget && (resumeRequested || session.active)
        ? await resolveManagedWakeTargetInTx(params.tx, { actorAccountId,
            requireAcceptedInputWake: params.currentAccess.level !== 'owner' || !resumeRequested,
            acceptWhilePoweringOff: true,
            machineId: admittedTarget.machineId, origin: { kind: 'session-input',
                session: { homeId: admittedTarget.homeId, sessionId: params.sessionId },
                pendingRequestId: params.requestId, requestedAt: requestedAt.getTime() } })
        : undefined;
    // Home calls the activity unknown once the runner's connection ends. The daemon starts nothing
    // while that runner still lives, and the message clears this request when it is taken. A cloud
    // computer keeps its own wake rule.
    const runnerGone = !resumeRequested && params.resumeWhenAvailable !== false && !managedTarget && admittedTarget !== undefined
        && (session.runtimeActivityState === 'unknown' || ownerSendAfterPublisherClosed) && params.currentAccess.level === 'owner'
        && await readManagedPendingActivationHoldReasonInTx(params.tx, { actorAccountId,
            machineId: admittedTarget.machineId, homeId: admittedTarget.homeId, resumeRequested: false }) === undefined;
    // Somebody the owner lets steer asks with their own message only. The owner's computer decides: it starts a Session
    // that Happier put to sleep, not one that a person stopped.
    const guestWake = resumeRequested && !managedTarget && admittedTarget !== undefined && !session.active
        && params.currentAccess.level !== 'owner' && params.currentAccess.level !== 'view' && params.currentAccess.accountId !== session.accountId
        && inputAdmissionReceipt.issuer === 'authenticatedAccount'
        && inputAdmissionReceipt.actorAccountId === params.currentAccess.accountId
        && await mayGuestMessageAskForStartInTx(params.tx, { ownerAccountId: session.accountId, machineId: admittedTarget.machineId });
    // A start that is already on its way brings this message along; taking its place would cancel it.
    if (guestWake && session.pendingActivationStatus === 'waiting' && session.pendingActivationRequestId !== params.requestId) return undefined;
    // Any other shared input can trigger the custodian's existing managed wake policy;
    // it cannot acquire ordinary Session start authority or vendor control.
    if ((params.currentAccess.level !== 'owner' || !resumeRequested) && !managedTarget && !runnerGone && !guestWake) return undefined;
    if (inputAdmissionReceipt.issuer === 'authenticatedMachine' && !managedTarget && !admittedTarget) return undefined;
    if (priorTarget && managedTarget && priorTarget.managedId !== managedTarget.managedId) return undefined;
    const sender: InputStartSender = ownerAdmission.sentByEmbedVisitor && params.askedByOwner
        ? { sentByEmbedVisitor: true, embedVisitorMayStartComputer: 'any' } : ownerAdmission;
    // The owner's computer checks what stopped the Session before it starts it for a message of a guest, an Embed's visitor
    // or a token with its own models or permission modes, unless the owner asks.
    const guestReceipt = inputAdmissionReceipt.issuer === 'authenticatedAccount' && (inputAdmissionReceipt.actorAccountId !== session.accountId
        || inputAdmissionReceipt.sentByEmbedVisitor || inputAdmissionReceipt.callerInputConstraints)
        ? inputAdmissionReceipt : undefined;
    const ownerAsks = params.askedByOwner === true ? true as const : undefined;
    const startRefused = managedTarget !== undefined
        && await isEmbedVisitorStartRefusedInTx(params.tx, { actorAccountId, machineId: managedTarget.enrolledMachineId, sender });
    // A start that is already on its way brings this message along; taking its place would cancel it.
    const keepsCurrentActivation = startRefused && session.pendingActivationStatus === 'waiting' && session.pendingActivationRequestId !== params.requestId;
    const hadPresentOwnerRequest = hasPresentOwnerStartRequest(eligible.inputAdmissionReceipt);
    const presentOwnerAsked = keepsCurrentActivation ? hadPresentOwnerRequest
        : admittedTarget !== undefined && ownerAsks === true && resumeRequested && params.verifiedPresentAccountCredential === true;
    if (sender !== ownerAdmission || guestReceipt && guestReceipt.startAskedByOwner !== ownerAsks
        || hadPresentOwnerRequest !== presentOwnerAsked) await params.tx.sessionPendingMessage.update({
        where: { sessionId_localId: { sessionId: params.sessionId, localId: params.requestId } },
        data: { inputAdmissionReceipt: { ...inputAdmissionReceipt, ...sender, ...(guestReceipt ? { startAskedByOwner: ownerAsks } : {}),
            ...(presentOwnerAsked ? { startRequestedByPresentOwner: true } : {}) } }, select: { id: true } });
    if (keepsCurrentActivation) return undefined;
    await params.tx.session.update({
        where: { id: params.sessionId },
        data: {
            pendingActivationRequestId: params.requestId,
            pendingActivationRequestedAt: requestedAt,
            pendingActivationStatus: 'waiting',
            pendingActivationFailureCode: startRefused ? storeActivationFailure('managed_start_refused', { reason: 'ineligible' }) : null,
            pendingActivationManagedTarget: managedTarget ?? getActivePrismaRuntime().DbNull,
        },
        select: { id: true },
    });
    let managedControllerPublication: PendingActivationPublicationTarget['managedControllerPublication'];
    if (managedTarget) {
        if (managedTarget.controller) {
            const controller = await params.tx.machine.findUniqueOrThrow({ where: { id: managedTarget.controller.machineId }, select: { accountId: true } });
            managedControllerPublication = await publishManagedWakeChangeInTx(params.tx, managedTarget, controller.accountId);
        } else managedControllerPublication = await publishManagedWakeChangeInTx(params.tx, managedTarget, session.accountId);
    }
    const targetMachine = admittedTarget ? await params.tx.machine.findUniqueOrThrow({ where: { id: admittedTarget.machineId }, select: { accountId: true } }) : undefined;
    return { accountId: session.accountId, requestId: params.requestId,
        authorization: { requestId: params.requestId, requestedAt: requestedAt.getTime(), status: 'waiting',
            ...(managedTarget ? { managedWakeTargetV1: managedTarget } : {}) },
        ...(admittedTarget && targetMachine ? { machinePublication: { target: admittedTarget,
            custodianAccountId: targetMachine.accountId, requestedAt: requestedAt.getTime() } } : {}),
        ...(managedControllerPublication ? { managedControllerPublication } : {}) };
}

/** Reconnect and lossy hints read one exact retained receipt, never enumerate candidate keys. */
export async function readPendingActivationTargetInTx(tx: Tx, sessionId: string): Promise<PendingActivationTarget | undefined> {
    return (await readPendingActivationTargetsInTx(tx, [sessionId])).get(sessionId);
}

/** Exact retained receipts and installation currentness, read as a set in the caller's snapshot. */
export async function readPendingActivationTargetsInTx(tx: Tx, sessionIds: readonly string[]): Promise<ReadonlyMap<string, PendingActivationTarget>> {
    const result = new Map<string, PendingActivationTarget>();
    const ids = [...new Set(sessionIds)];
    for (let offset = 0; offset < ids.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const sessions = await tx.session.findMany({ where: { id: { in: ids.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE) } },
            select: withSessionContentSelect({ ...AUTHORIZATION_SELECT, id: true, archivedAt: true }) }).then(decodeSessionStoredContent);
        const waiting = sessions.filter(session => session.archivedAt === null && session.pendingActivationStatus === 'waiting'
            && session.pendingActivationRequestId && session.pendingActivationRequestedAt);
        if (!waiting.length) continue;
        const pending = await tx.sessionPendingMessage.findMany({ where: { AND: ordinaryPendingMessageWhere(),
            OR: waiting.map(session => ({ sessionId: session.id, localId: session.pendingActivationRequestId! })) },
            select: { sessionId: true, localId: true, status: true, messageRole: true, deliveryState: true, providerAction: true,
                authorAccountId: true, inputAdmissionReceipt: true } });
        const bySession = new Map(pending.map(row => [row.sessionId, row]));
        const candidates = waiting.flatMap(session => {
            const row = bySession.get(session.id);
            const receipt = row && row.localId === session.pendingActivationRequestId
                ? readPendingSessionInputAdmission({ sessionId: session.id, accountId: session.accountId, pending: row }) : undefined;
            return row?.status === 'queued' && row.messageRole === 'user' && row.deliveryState === null && row.providerAction === null && receipt?.admittedTarget
                ? [{ session, target: receipt.admittedTarget }] : [];
        });
        const current = await areCurrentSessionInputMachineTargetsInTx(tx, candidates.map(row => row.target));
        const admitted = candidates.filter((_row, index) => current[index]);
        if (!admitted.length) continue;
        const machines = await tx.machine.findMany({ where: { id: { in: [...new Set(admitted.map(row => row.target.machineId))] } }, select: { id: true, accountId: true } });
        const custodians = new Map(machines.map(row => [row.id, row.accountId]));
        for (const { session, target } of admitted) {
            const custodianAccountId = custodians.get(target.machineId);
            if (!custodianAccountId) throw new Error('Current pending activation Machine missing');
            result.set(session.id, { accountId: session.accountId, requestId: session.pendingActivationRequestId!,
                machinePublication: { target, custodianAccountId, requestedAt: session.pendingActivationRequestedAt!.getTime() } });
        }
    }
    return result;
}

/** The computer behind a socket, only as the socket proved it. */
export type ProvenMachineInstallation = Readonly<{ custodianAccountId: string; machineId: string; installationId: string }>;

/**
 * The waiting starts this computer may learn about and refuse: admitted for exactly this installation, for somebody
 * else than its owner, in a Session whose last runner was here and is gone. A signed birth names its computer before the
 * first runner, and a moved Session still names the former one: both starts are on their way.
 */
export async function readWaitingGuestStartsInTx(tx: Tx, computer: ProvenMachineInstallation,
    sessionIds: readonly string[]): Promise<readonly WaitingRequesterStartV1[]> {
    return (await readWaitingGuestStartPublicationsInTx(tx, computer, sessionIds))
        .map(({ accountId, requestId, machinePublication: { target, requestedAt } }) =>
            ({ sessionId: target.sessionId, requestId, requestedAt, accountId }));
}

export async function readWaitingGuestStartPublicationsInTx(tx: Tx, computer: ProvenMachineInstallation,
    sessionIds: readonly string[]) {
    const stopped = new Map<string, number>();
    for (const chunk of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const rows = await tx.session.findMany({ where: { id: { in: [...chunk] }, accountId: { not: computer.custodianAccountId },
            active: false, pendingActivationStatus: 'waiting', publisherGeneration: { gt: 0 } },
            select: { id: true, accountId: true, runtimeMachineTarget: true, pendingVersion: true } });
        for (const session of rows) {
            const last = readRetainedSessionMachineBinding(session);
            if (last?.machineId === computer.machineId && last.installationId === computer.installationId) {
                stopped.set(session.id, session.pendingVersion);
            }
        }
    }
    return [...await readPendingActivationTargetsInTx(tx, [...stopped.keys()])].flatMap(([sessionId, { accountId, requestId, machinePublication }]) =>
        machinePublication?.target.machineId === computer.machineId
        && machinePublication.target.installationId === computer.installationId
        && machinePublication.custodianAccountId === computer.custodianAccountId
            ? [{ requestId, accountId, machinePublication, pendingVersion: stopped.get(sessionId)! }] : []);
}

export async function reconcilePendingActivationAuthorizationForRemovedRequestInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    requestId: string;
}>): Promise<boolean> {
    await acquireSessionAccountCursorLocksInTx(params.tx, [params.sessionId], [], { reuseHeldAudience: 'projection' });
    const session = await params.tx.session.findUniqueOrThrow({
        where: { id: params.sessionId },
        select: withSessionContentSelect(AUTHORIZATION_SELECT),
    }).then(decodeSessionStoredContent);
    if (session.pendingActivationRequestId !== params.requestId) return false;
    const updated = await params.tx.session.updateMany({
        where: {
            id: params.sessionId,
            pendingActivationRequestId: params.requestId,
            pendingActivationRequestedAt: session.pendingActivationRequestedAt,
        },
        data: clearAuthorizationData(),
    });
    return updated.count > 0;
}

export async function markPendingActivationAuthorizationFailedInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    requestId: string;
    requestedAt: Date;
    failureCode: PendingActivationFailureCodeV1;
    failureDetails?: PendingActivationFailureDetailsV1;
}>): Promise<boolean> {
    await acquireSessionAccountCursorLocksInTx(params.tx, [params.sessionId]);
    if (params.failureCode === 'runtime_start_failed') {
        const session = await params.tx.session.findUnique({ where: { id: params.sessionId }, select: withSessionContentSelect(AUTHORIZATION_SELECT) }).then(decodeSessionStoredContent);
        const authorization = session ? mapPendingActivationAuthorization(session) : undefined;
        const target = authorization?.managedWakeTargetV1;
        if (authorization?.status === 'waiting' && target && authorization.requestId === params.requestId
            && authorization.requestedAt === params.requestedAt.getTime()) {
            // A runtime report cannot settle compute's still-pending wake.
            // Its signed policy owner reports definite power/Ask failures;
            // ordinary Agent-start failures apply only after compute runs.
            const row = await params.tx.managedMachine.findUnique({ where: { id: target.managedId } });
            if (!row || row.homeId !== target.homeId || row.enrolledMachineId !== target.enrolledMachineId) return false;
            const machine = projectManagedMachine(row);
            if (machine.observation?.availability !== 'present' || machine.observation.power !== 'running'
                || machine.observation.storage === 'lost' || machine.submittedNativeEffect) return false;
        }
    }
    const updated = await params.tx.session.updateMany({
        where: {
            id: params.sessionId,
            pendingActivationRequestId: params.requestId,
            pendingActivationRequestedAt: params.requestedAt,
            pendingActivationStatus: 'waiting',
        },
        data: {
            pendingActivationStatus: 'failed',
            pendingActivationFailureCode: params.failureDetails ? storeActivationFailure(params.failureCode, params.failureDetails) : params.failureCode,
        },
    });
    return updated.count > 0;
}
