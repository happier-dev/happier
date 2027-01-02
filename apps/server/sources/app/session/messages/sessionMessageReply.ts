import { projectSessionRuntimeIssueForRecipientV1, projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { isSessionCredentialRefusal } from '@/app/session/turns/decideSessionTurnMutation';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isProjectedSessionStalledV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { isDeepStrictEqual } from 'node:util';
import { SessionMessageReplyProgressV1Schema, deriveSessionMessageReplyReturnLocalIdV1, deriveSessionMessageReplyAnswerLocalIdV1, type SessionMessageReplyAdmissionV1, type SessionMessageReplyMutationV1,
    type SessionMessageReplyMutationResultV1, type SessionMessageReplyOutcomeV1, type SessionMessageReplyProgressV1,
    type SessionMessageReplyReadResultV1, type SessionMessageReplyPendingPageV1, type SessionMessageReplyOperationV1,
    type SessionMessageReplyMachineMutationV1, type SessionMessageReplyMachinePendingPageV1,
    type SessionMessageReplySourceTurnReleaseV1, type SessionMessageReplySourceTurnReleaseResultV1, type SessionMessageReplyAccountMutationV1,
    SessionMessageReplyPendingHintV1Schema, type SessionMessageDiscussionReplyReturnV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { parseStoredSessionRuntimeIssue, parseStoredSessionTurnTranscriptAnchors } from '@/app/session/turns/parseSessionTurnState';
import { resolveEffectiveSessionAccessForSessionsInTx, resolveSessionAccessForOperation, type EffectiveSessionAccess } from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveDiscussionContextInTx, resolveDiscussionContextsInTx, discussionContextStorageAdapter, resolveDiscussionAudienceInTx } from '@/app/discussions/access';
import { mayInjectResourceContextInTx } from '@/app/session/access/sessionContextInjection';
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from '@/app/session/access/sessionRecipients';
import { isPublicSessionShareActive } from '@/app/share/publicSessionSharePublication';
import { resolveResourceGrantAccessFromFacts } from '@/app/teams/resourceGrantAccess';
import { discussionParticipantCanAnswerV1, type DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/participants';
import type { DiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { StoredDiscussionMessageAddressingSchema, type StoredDiscussionMessageAddressing } from '@/app/discussions/discussionMessageAddressingStorage';
import { DiscussionProducerV1StoredSchema } from '@happier-dev/protocol/discussions/content';
import { hasExactCurrentPublisherAuthorityInTx } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import type { CurrentSessionPublisherAuthority } from '@/app/presence/sessionPublisherPresence';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { buildSessionMessagePublicationWhere, loadSessionTranscriptPublication } from '@/app/session/sessionTranscriptPublicationPolicy';
import { afterTx, inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { eventRouter } from '@/app/events/eventRouter';
import { SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/messages/sessionTranscriptPageLimits';
import { deriveWorkflowSessionInputLocalIdV2, type SessionInputWorkflowV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionInputSourceSessionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveMachineAdmissionInTx, resolveMachineAdmissionsInTx } from '@/app/machines/machineAccess';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import type { Prisma } from '@prisma/client';
import { log } from '@/utils/logging/log';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { markDiscussionReadersChangedInTx } from '@/app/discussions/changes';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import type { SessionMessageReplyPublicationFailureV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readStoredSessionInputAdmissionReceipt } from './storedSessionInputAdmissionReceipt';

const selection = { id: true, replyProgress: true, targetExecutionRunId: true, inputAdmissionReceipt: true } as const;
type Original = { sessionId: string; localId: string; pendingId?: string; messageId?: string; progress: SessionMessageReplyProgressV1 | null; malformed: boolean;
    storedProgress: Prisma.JsonValue; messageSeq?: number; targetExecutionRunId: string | null; sidechainId: string | null; targetMachineId: string | null;
    requesterAccountId: string | null };

export function readAdmittedAccountAgentReturnSource(progress: SessionMessageReplyProgressV1 | null, requesterAccountId: string | null) {
    return requesterAccountId && progress?.mode === 'return' && !progress.discussion ? progress.sourceSession : undefined;
}

function readRequesterAgentReturnSource(original: Original, accountId: string, authentication: SessionAccessAuthentication) {
    const source = readAdmittedAccountAgentReturnSource(original.progress, original.requesterAccountId);
    return source && original.requesterAccountId === accountId
        && (!authentication.contentDisclosureSessionId || authentication.contentDisclosureSessionId === source.sourceSessionId)
        ? source : undefined;
}

/** The answering host can inspect its own turn and outcome without learning the return address. */
function projectAgentReturnForAnsweringSession(progress: SessionMessageReplyProgressV1): SessionMessageReplyProgressV1 {
    return { v: 1, mode: 'wait', disposition: progress.outcome ? 'released' : 'observing',
        ...(progress.acceptedTurnId ? { acceptedTurnId: progress.acceptedTurnId } : {}),
        ...(progress.outcome ? { outcome: progress.outcome } : {}) };
}

function parseProgress(value: unknown): SessionMessageReplyProgressV1 | null {
    const parsed = SessionMessageReplyProgressV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

type ReplyKey = Readonly<{ sessionId: string; localId: string }>;
const replyKey = (key: ReplyKey) => JSON.stringify([key.sessionId, key.localId]);
const storedReplyProgress = createStoredReadSchema(SessionMessageReplyProgressV1Schema);

export function readStoredSessionMessageReplyProgress(value: unknown): SessionMessageReplyProgressV1 | undefined {
    return storedReplyProgress.safeParse(value).data;
}
const pendingOriginalSelection = { ...selection, sessionId: true, localId: true } as const;
const pendingDeliverySelection = { status: true, deliveryState: true, deliveryBlockedReason: true } as const;
const messageOriginalSelection = { ...selection, sessionId: true, localId: true, sidechainId: true, seq: true } as const;
type PendingOriginalRow = Prisma.SessionPendingMessageGetPayload<{ select: typeof pendingOriginalSelection }>
    & Partial<Prisma.SessionPendingMessageGetPayload<{ select: typeof pendingDeliverySelection }>>;
type MessageOriginalRow = Prisma.SessionMessageGetPayload<{ select: typeof messageOriginalSelection }>;

export function hasDiscussionInputAdmissionReceipt(value: unknown, address: DiscussionAddressingV1): boolean {
    const receipt = readStoredSessionInputAdmissionReceipt(value);
    return receipt?.issuer === 'authenticatedMachine'
        && receipt.admittedTarget?.sessionId === address.participantSessionId
        && isDeepStrictEqual(receipt.discussionAddressing, address);
}

/** Exact demanded keys only; the shared provider boundary chunks bindings, never results. */
async function readOriginalRows(tx: Tx, keys: readonly ReplyKey[],
    consume: (key: string, identity: ReplyKey, pending: PendingOriginalRow | undefined, message: MessageOriginalRow | undefined) => void,
    includePendingDelivery = false): Promise<void> {
    const unique = [...new Map(keys.map(key => [replyKey(key), key])).values()];
    for (const chunk of portableQueryChunks({ values: unique, bindingsPerValue: 2, fixedBindings: 1 })) {
        const where = { sessionId: { in: [...new Set(chunk.map(key => key.sessionId))] },
            localId: { in: [...new Set(chunk.map(key => key.localId))] } };
        const pendingRows = await tx.sessionPendingMessage.findMany({ where, select: {
            ...pendingOriginalSelection, ...(includePendingDelivery ? pendingDeliverySelection : {}),
        } });
        const messages = await tx.sessionMessage.findMany({ where, select: messageOriginalSelection });
        const pendingByKey = new Map(pendingRows.map(row => [replyKey(row), row]));
        const messagesByKey = new Map(messages.flatMap(row => row.localId === null ? [] : [[replyKey({ ...row, localId: row.localId }), row] as const]));
        for (const identity of chunk) {
            const key = replyKey(identity);
            const pending = pendingByKey.get(key);
            const message = messagesByKey.get(key);
            if (pending || message) consume(key, identity, pending, message);
        }
    }
}

async function readOriginals(tx: Tx, keys: readonly ReplyKey[]): Promise<ReadonlyMap<string, Original>> {
    const originals = new Map<string, Original>();
    await readOriginalRows(tx, keys, (key, identity, pending, message) => {
        // Pending retains custody until its retirement; a materialized copy is not a second authority.
        const raw = pending?.replyProgress ?? message?.replyProgress;
        const progress = parseProgress(raw);
        const receipt = readStoredSessionInputAdmissionReceipt(pending?.inputAdmissionReceipt ?? message?.inputAdmissionReceipt);
        originals.set(key, { ...identity, ...(pending ? { pendingId: pending.id } : {}), ...(message ? { messageId: message.id } : {}), progress,
            storedProgress: raw ?? null, ...(message ? { messageSeq: message.seq } : {}), malformed: raw != null && progress === null,
            targetExecutionRunId: pending?.targetExecutionRunId ?? message?.targetExecutionRunId ?? null,
            sidechainId: message?.sidechainId ?? null,
            requesterAccountId: receipt?.issuer === 'authenticatedAccount'
                ? receipt.actorAccountId : null,
            targetMachineId: receipt && (receipt.issuer === 'authenticatedMachine'
                || receipt.issuer === 'authenticatedAccount' && progress?.humanOrigin !== undefined)
                ? receipt.admittedTarget?.machineId ?? null : null });
    });
    return originals;
}

/** The Discussion reader has already admitted these originals. Read only their persisted custody. */
export async function readDiscussionOriginalCustodyInTx(tx: Tx, addresses: readonly DiscussionAddressingV1[]) {
    const addressByLocalId = new Map(addresses.map(address => [deriveDiscussionFollowInputLocalIdV1(address), address]));
    const accepted = new Set<string>();
    const held = new Set<string>();
    const failures = new Map<string, SessionMessageReplyPublicationFailureV1>();
    const keys = [...addressByLocalId].map(([localId, address]) => ({ sessionId: address.participantSessionId, localId }));
    await readOriginalRows(tx, keys, (_key, { localId }, pending, message) => {
        const address = addressByLocalId.get(localId)!;
        const pendingAccepted = pending !== undefined && hasDiscussionInputAdmissionReceipt(pending.inputAdmissionReceipt, address);
        if (pendingAccepted || message && hasDiscussionInputAdmissionReceipt(message.inputAdmissionReceipt, address)) accepted.add(localId);

        // A retained Pending original takes precedence over the materialized copy.
        const rawProgress = pending?.replyProgress ?? message?.replyProgress;
        const progress = parseProgress(rawProgress);
        if (progress?.returnPublication?.kind === 'failed' && !progress.returnPublication.failure.retryable
            && progress.disposition === 'released' && isDeepStrictEqual(progress.discussion, address)) {
            failures.set(localId, progress.returnPublication.failure);
        } else if (pendingAccepted && pending?.status === 'queued' && pending.deliveryState === 'blocked'
            && pending.deliveryBlockedReason === 'session_input_target_unavailable') {
            const pendingProgress = storedReplyProgress.safeParse(pending.replyProgress);
            if (pendingProgress.success && pendingProgress.data.disposition !== 'released'
                && isDeepStrictEqual(pendingProgress.data.discussion, address)) held.add(localId);
        }
    }, true);
    return { accepted, held, failures };
}

async function readOriginal(tx: Tx, sessionId: string, localId: string): Promise<Original | null> {
    return (await readOriginals(tx, [{ sessionId, localId }])).get(replyKey({ sessionId, localId })) ?? null;
}

function buildReplyPendingHint(original: ReplyKey, workflow?: SessionInputWorkflowV2) {
    return SessionMessageReplyPendingHintV1Schema.parse({ type: 'session-message-reply-pending-v1', v: 1,
        sessionId: original.sessionId, requestLocalId: original.localId, ...(workflow ? { workflowRunId: workflow.runId } : {}) });
}

async function writeOriginal(tx: Tx, original: Original, progress: SessionMessageReplyProgressV1): Promise<SessionMessageReplyProgressV1> {
    if (progress.returnPublication?.kind === 'failed' && progress.returnPublication.failure.retryable
        && original.progress && (progress.acceptedTurnId !== original.progress.acceptedTurnId
        || !isDeepStrictEqual(progress.outcome, original.progress.outcome))) {
        const { returnPublication: _previousPublication, ...advanced } = progress;
        progress = advanced;
    }
    if (isDeepStrictEqual(original.progress, progress)) return progress;
    const data = { replyProgress: SessionMessageReplyProgressV1Schema.parse(progress),
        replySourceSessionId: progress.humanOrigin?.sessionId ?? progress.sourceSession?.sourceSessionId ?? null,
        replySourceTurnId: progress.sourceSession?.sourceTurnId ?? null,
        replyDisposition: progress.disposition };
    if (!original.progress || original.storedProgress === null) throw new Error('Original reply custody is unavailable');
    // Source-turn release and target completion can touch different Session locks.
    // CAS the canonical original, replaying through the existing transaction owner.
    const changed = original.pendingId
        ? await tx.sessionPendingMessage.updateMany({ where: { id: original.pendingId, replyProgress: { equals: original.storedProgress } }, data })
        : await tx.sessionMessage.updateMany({ where: { id: original.messageId, replyProgress: { equals: original.storedProgress } }, data });
    if (changed.count !== 1) throw new TransactionReplayRequiredError('session-input-reply-progress-changed');
    if (original.pendingId && original.messageId) await tx.sessionMessage.update({ where: { id: original.messageId }, data, select: { id: true } });
    const visibleFailure = (value: SessionMessageReplyProgressV1['returnPublication']) =>
        value?.kind === 'failed' && !value.failure.retryable ? value.failure : null;
    if (progress.discussion && progress.disposition !== 'returned'
        && !isDeepStrictEqual(visibleFailure(progress.returnPublication), visibleFailure(original.progress.returnPublication))) {
        await markDiscussionReadersChangedInTx({ tx, discussionId: progress.discussion.discussionId });
    }
    const workflowPublicationChanged = progress.workflow !== undefined
        && !isDeepStrictEqual(progress.returnPublication, original.progress.returnPublication);
    const outcomeChanged = !isDeepStrictEqual(progress.outcome, original.progress.outcome);
    if (progress.acceptedTurnId !== original.progress.acceptedTurnId
        || outcomeChanged
        || progress.disposition === 'return_pending' && original.progress.disposition !== 'return_pending'
        || workflowPublicationChanged) {
        afterTx(tx, async () => {
            // Held `?wait=settled` reads re-read this custody once its outcome settles.
            if (outcomeChanged) eventRouter.announceSessionInputReplyChange({ sessionId: original.sessionId, localId: original.localId });
            try {
                const session = await db.session.findUnique({ where: { id: original.sessionId }, select: { accountId: true } });
                if (session) {
                    const payload = buildReplyPendingHint(original, progress.workflow);
                    await eventRouter.emitEphemeral({ userId: session.accountId, payload,
                        recipientFilter: { type: 'all-interested-in-session', sessionId: original.sessionId } });
                    // A shared Account wait has no source Session socket. Wake the
                    // admitted requester through the existing access-qualified delivery.
                    if (progress.mode === 'wait' && progress.disposition === 'observing' && outcomeChanged && progress.outcome
                        && original.requesterAccountId && original.requesterAccountId !== session.accountId) {
                        await eventRouter.emitEphemeral({ userId: original.requesterAccountId, payload,
                            recipientFilter: { type: 'all-interested-in-session', sessionId: original.sessionId } });
                    }
                    const agentReturnSource = readAdmittedAccountAgentReturnSource(progress, original.requesterAccountId);
                    const sourceSessionId = progress.humanOrigin?.sessionId ?? (agentReturnSource ? undefined : progress.sourceSession?.sourceSessionId);
                    if (sourceSessionId && sourceSessionId !== original.sessionId) {
                        const source = await db.session.findUnique({ where: { id: sourceSessionId }, select: { accountId: true } });
                        // User-scoped UI sockets already receive the target
                        // Account's hint. Only a different source Account needs
                        // another publication; otherwise one change arrives twice.
                        if (source && source.accountId !== session.accountId) await eventRouter.emitEphemeral({ userId: source.accountId, payload,
                            recipientFilter: { type: 'all-interested-in-session', sessionId: sourceSessionId } });
                    }
                    if ((progress.disposition === 'return_pending' || workflowPublicationChanged) && original.targetMachineId) {
                        const machine = await inReadSnapshot(tx => resolveMachineAdmissionInTx(tx, {
                            actorAccountId: session.accountId, machineId: original.targetMachineId!,
                        }));
                        if (machine.kind === 'admitted') await eventRouter.emitEphemeral({ userId: machine.custodianAccountId,
                            payload, recipientFilter: { type: 'machine-only', machineId: machine.machineId } });
                    }
                    // The requester's Account supplies return credentials;
                    // recovery need not run on the destination's host. A hint
                    // wakes the existing finite recovery read, without handing
                    // the execution Account source keys or delivery authority.
                    if (progress.disposition === 'return_pending' && (progress.humanOrigin || agentReturnSource) && original.requesterAccountId) {
                        const requesterAccountId = original.requesterAccountId;
                        const machines = await inReadSnapshot(async tx => {
                            if (!agentReturnSource && !await isSessionInputReplySourceCurrentInTx(tx, requesterAccountId, progress, undefined,
                                { requesterAccountId, sessionId: original.sessionId })) return [];
                            const candidates = await tx.machine.findMany({ where: { accountId: requesterAccountId }, select: { id: true } });
                            const admissions = await resolveMachineAdmissionsInTx(tx, {
                                actorAccountId: requesterAccountId,
                                machineIds: candidates.map(candidate => candidate.id),
                            });
                            return [...admissions.values()].filter(
                                (machine): machine is Extract<typeof machine, { kind: 'admitted' }> => machine.kind === 'admitted',
                            );
                        });
                        for (const machine of machines) await eventRouter.emitEphemeral({ userId: machine.custodianAccountId,
                            payload, recipientFilter: { type: 'machine-only', machineId: machine.machineId } });
                    }
                }
            } catch {
                log({ module: 'session-message-reply', level: 'warn', event: 'reply-pending-hint-failed' },
                    'Reply custody is retained after its pending hint could not be published');
            }
        });
    }
    return progress;
}

/** Keep UNION ordering and cursor comparison at the database's own identifier collation. */
async function listOriginalReplyKeysInTx(tx: Tx, scope: Readonly<{ sessionId: string } | { machineId: string; accountId: string } | { sourceSessionId: string }>,
    after?: Readonly<{ sessionId: string; localId: string }>): Promise<Array<{ sessionId: string; localId: string }>> {
    const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const quote = (identifier: string) => provider === 'mysql' ? `\`${identifier}\`` : `"${identifier}"`;
    const values: Array<string | number> = [];
    const bind = (value: string | number) => { values.push(value); return provider === 'postgres' ? `$${values.length}` : '?'; };
    const select = (table: 'SessionPendingMessage' | 'SessionMessage') => `SELECT ${quote('sessionId')}, ${quote('localId')} FROM ${quote(table)}
        WHERE ${quote('replyDisposition')} = ${bind('return_pending')} AND ${quote('localId')} IS NOT NULL AND ${'sessionId' in scope
            ? `${quote('sessionId')} = ${bind(scope.sessionId)}`
            : 'sourceSessionId' in scope
                ? `${quote('replySourceSessionId')} = ${bind(scope.sourceSessionId)}`
                : `((${quote('replyTargetMachineId')} = ${bind(scope.machineId)} AND ${quote('sessionId')} IN (SELECT ${quote('id')} FROM ${quote('Session')} WHERE ${quote('accountId')} = ${bind(scope.accountId)}))
                OR (${quote('authorAccountId')} = ${bind(scope.accountId)} AND ${quote('replySourceSessionId')} IN
                    (SELECT ${quote('id')} FROM ${quote('Session')} WHERE ${quote('accountId')} = ${bind(scope.accountId)})))`}`;
    const union = `${select('SessionPendingMessage')} UNION ${select('SessionMessage')}`;
    const cursor = after ? `WHERE (${quote('sessionId')} > ${bind(after.sessionId)} OR (${quote('sessionId')} = ${bind(after.sessionId)} AND ${quote('localId')} > ${bind(after.localId)}))` : '';
    // Identifiers above are server constants. Every caller value remains a bound parameter.
    return tx.$queryRawUnsafe<Array<{ sessionId: string; localId: string }>>(`SELECT ${quote('sessionId')}, ${quote('localId')} FROM (${union}) ${quote('originals')}
        ${cursor} ORDER BY ${quote('sessionId')}, ${quote('localId')} LIMIT ${bind(SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 + 1)}`, ...values);
}

/** A committed reopen invalidates the existing recovery read for replies waiting on this Session. */
export async function publishReplyRecoveryForReopenedPlainSession(sessionId: string, accountId: string): Promise<void> {
    try {
        const recipients = await inReadSnapshot(async tx => {
            const source = await tx.session.findFirst({ where: { id: sessionId, accountId, encryptionMode: 'plain',
                account: { encryptionMode: 'e2ee' } }, select: { id: true } });
            if (!source) return [];
            const originalByMachine = new Map<string, ReplyKey>();
            let requesterOriginal: ReplyKey | undefined;
            let after: ReplyKey | undefined;
            do {
                const keys = await listOriginalReplyKeysInTx(tx, { sourceSessionId: sessionId }, after);
                const page = keys.slice(0, SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1);
                const originals = await readOriginals(tx, page);
                if (page.length === 0) break;
                const ownedReceivers = new Set((await tx.session.findMany({ where: { accountId,
                    id: { in: [...new Set(page.map(key => key.sessionId))] } }, select: { id: true } })).map(row => row.id));
                for (const original of originals.values()) {
                    const progress = original.progress;
                    if (progress?.disposition !== 'return_pending' || !progress.outcome || progress.discussion || progress.workflow) continue;
                    if ((progress.humanOrigin?.sessionId === sessionId
                        || readAdmittedAccountAgentReturnSource(progress, original.requesterAccountId)?.sourceSessionId === sessionId)
                        && original.requesterAccountId === accountId) {
                        requesterOriginal ??= original;
                    } else if (progress.sourceSession?.sourceSessionId === sessionId && original.targetMachineId
                        && ownedReceivers.has(original.sessionId)) {
                        originalByMachine.set(original.targetMachineId, original);
                    }
                }
                after = keys.length > page.length ? page.at(-1) : undefined;
            } while (after);
            if (requesterOriginal) {
                const machines = await tx.machine.findMany({ where: { accountId }, select: { id: true } });
                for (const machine of machines) if (!originalByMachine.has(machine.id)) originalByMachine.set(machine.id, requesterOriginal);
            }
            if (!originalByMachine.size) return [];
            const admissions = await resolveMachineAdmissionsInTx(tx, { actorAccountId: accountId, machineIds: [...originalByMachine.keys()] });
            return [...admissions.values()].flatMap(machine => {
                if (machine.kind !== 'admitted') return [];
                const original = originalByMachine.get(machine.machineId);
                return original ? [{ machine, original }] : [];
            });
        });
        for (const { machine, original } of recipients) {
            await eventRouter.emitEphemeral({ userId: machine.custodianAccountId,
                payload: buildReplyPendingHint(original),
                recipientFilter: { type: 'machine-only', machineId: machine.machineId } });
        }
    } catch {
        log({ module: 'session-message-reply', level: 'warn', event: 'reply-reopen-hint-failed' },
            'Reply custody is retained after its pending hint could not be published');
    }
}

/** The existing admitted Machine is only a recovery executor for its original inputs. */
export async function isSessionMessageReplyMachineCurrentInTx(tx: Tx, params: Readonly<{
    accountId: string; machineId: string; installationId?: string;
}>): Promise<boolean> {
    const machine = await resolveMachineAdmissionInTx(tx, { actorAccountId: params.accountId, machineId: params.machineId });
    return machine.kind === 'admitted'
        && (params.installationId === undefined || machine.installationId === params.installationId);
}

export async function listSessionMessageRepliesPendingForMachineInTx(tx: Tx, params: Readonly<{
    accountId: string; machineId: string; after?: { sessionId: string; localId: string }; authentication: SessionAccessAuthentication;
    machineVerified?: boolean;
}>): Promise<SessionMessageReplyMachinePendingPageV1> {
    const empty = { v: 1 as const, entries: [], nextAfter: null };
    if (!params.machineVerified && !await isSessionMessageReplyMachineCurrentInTx(tx, params)) return empty;
    const originals = await listOriginalReplyKeysInTx(tx, { machineId: params.machineId, accountId: params.accountId }, params.after);
    const entries: SessionMessageReplyMachinePendingPageV1['entries'] = [];
    const replies = await readSessionMessageRepliesInTx(tx, { ...params, recoveryMachineId: params.machineId,
        requests: originals.slice(0, SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1) });
    for (const { sessionId, localId, reply: visible } of replies) {
        if (visible.status === 'available' && visible.progress.disposition === 'return_pending' && visible.progress.outcome) {
            entries.push({ requestSessionId: sessionId, requestLocalId: localId, progress: visible.progress,
                ...(visible.returnRecipient ? { returnRecipient: visible.returnRecipient } : {}) });
        }
    }
    return { v: 1, entries, nextAfter: originals.length > SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 ? originals[SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 - 1]! : null };
}

/** Execution custody never confers access to a person's private return Session. */
async function canRecoverOriginalReplyInTx(tx: Tx, original: Original, params: Readonly<{ accountId: string; machineId: string }>,
    sessionOwned?: boolean): Promise<boolean> {
    if (original.progress?.humanOrigin || readAdmittedAccountAgentReturnSource(original.progress, original.requesterAccountId)) {
        // Account credentials recover the request; ordinary send admission
        // independently resolves the destination's current execution Machine.
        return original.requesterAccountId === params.accountId;
    }
    return original.targetMachineId === params.machineId
        && (sessionOwned ?? await tx.session.findFirst({ where: { id: original.sessionId, accountId: params.accountId }, select: { id: true } }) !== null);
}

/** Indexed original-input recovery page; it neither scans transcript content nor creates delivery custody. */
export async function listSessionMessageRepliesPendingInTx(tx: Tx, params: Readonly<{
    accountId: string; sessionId: string; afterLocalId?: string; authentication: SessionAccessAuthentication;
}>): Promise<SessionMessageReplyPendingPageV1> {
    const access = await resolveEffectiveSessionAccessForSessionsInTx(tx, { ...params, sessionIds: [params.sessionId] });
    if (!access.get(params.sessionId)?.capabilities.readTranscript) return { v: 1, entries: [], nextAfterLocalId: null };
    const originals = await listOriginalReplyKeysInTx(tx, { sessionId: params.sessionId }, params.afterLocalId
        ? { sessionId: params.sessionId, localId: params.afterLocalId } : undefined);
    const entries: SessionMessageReplyPendingPageV1['entries'] = [];
    const replies = await readSessionMessageRepliesWithAccessInTx(tx, { ...params,
        requests: originals.slice(0, SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1) }, access);
    for (const { localId, reply: result } of replies) {
        if (result.status === 'available' && result.progress.disposition === 'return_pending') entries.push({ requestLocalId: localId, progress: result.progress,
            ...(result.returnRecipient ? { returnRecipient: result.returnRecipient } : {}) });
    }
    return { v: 1, entries, nextAfterLocalId: originals.length > SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 ? originals[SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 - 1]!.localId : null };
}

/** Authenticated original input admission binds the destination without inventing a causal turn. */
export async function createSessionInputReplyProgressInTx(tx: Tx, params: Readonly<{
    accountId: string; reply: SessionMessageReplyAdmissionV1; authentication?: SessionAccessAuthentication; requestSessionId?: string;
}>): Promise<SessionMessageReplyProgressV1 | null> {
    if (params.reply.humanOrigin) {
        if (params.reply.mode !== 'return' || params.reply.sourceSession || params.reply.discussion || params.reply.actionRequestAttributionV1
            || params.authentication?.authority !== 'present_user' || !params.requestSessionId) return null;
        const progress: SessionMessageReplyProgressV1 = { v: 1, ...params.reply, disposition: 'return_pending' };
        return await isSessionInputReplySourceCurrentInTx(tx, params.accountId, progress, params.authentication,
            { requesterAccountId: params.accountId, sessionId: params.requestSessionId }) ? progress : null;
    }
    if (params.reply.discussion) {
        if ((params.reply.workflow ? params.reply.mode !== 'wait' : params.reply.mode !== 'return')
            || params.requestSessionId !== undefined && params.reply.discussion.participantSessionId !== params.requestSessionId) return null;
        const destination = await readDiscussionReplyDestinationAdmissionInTx(tx, {
            accountId: params.accountId, discussion: params.reply.discussion, workflow: params.reply.workflow,
        }, false);
        if (!destination) return null;
        // The accepted Workflow chooses its executing leaf; the original
        // message's producer is not that leaf's causal admission authority.
        if (!params.reply.workflow && !isDiscussionQuestionProducerMatchingSourceSession(destination.producerV1, params.reply.sourceSession, destination.disposition)) return null;
        return { v: 1, ...params.reply, disposition: destination.disposition };
    }
    if (!params.reply.sourceSession) return params.reply.mode === 'wait' ? { v: 1, ...params.reply, disposition: 'observing' } : null;
    const sourceInput = params.reply.sourceSession.sourceInputId ? await tx.sessionMessage.findUnique({ where: { sessionId_localId: {
        sessionId: params.reply.sourceSession.sourceSessionId, localId: params.reply.sourceSession.sourceInputId,
    } }, select: { targetExecutionRunId: true, acceptedTurnId: true, session: { select: { accountId: true, archivedAt: true } } } }) : null;
    if (sourceInput?.targetExecutionRunId && sourceInput.acceptedTurnId !== params.reply.sourceSession.sourceTurnId) return null;
    const source = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: {
        sessionId: params.reply.sourceSession.sourceSessionId, turnId: params.reply.sourceSession.sourceTurnId,
    } }, select: { status: true, session: { select: { accountId: true, archivedAt: true } } } });
    if (!source) {
        // Run-native turns have no primary SessionTurn row. Their accepted input
        // is already stamped by the canonical Pending acceptance owner.
        if (!sourceInput?.targetExecutionRunId || sourceInput.acceptedTurnId !== params.reply.sourceSession.sourceTurnId
            || sourceInput.session.accountId !== params.accountId || sourceInput.session.archivedAt !== null) return null;
        return { v: 1, ...params.reply, disposition: 'observing' };
    }
    if (source.session.accountId !== params.accountId || source.session.archivedAt !== null) return null;
    return { v: 1, ...params.reply, disposition: source.status === 'in_progress' ? 'observing'
        : params.reply.mode === 'return' ? 'return_pending' : 'released' };
}

/** The existing provider-accepted Pending owner supplies the witnessed native turn for primary and Run inputs. */
export async function bindSessionInputReplyAcceptedTurnInTx(tx: Tx, params: Readonly<{
    sessionId: string; localId: string; acceptedTurnId?: string;
    /** The host handled the input itself, such as `/compact`: no turn will ever answer it. */
    handledWithoutTurn?: boolean;
    localCommandFailure?: SessionRuntimeIssueV1;
}>): Promise<boolean> {
    const original = await readOriginal(tx, params.sessionId, params.localId);
    if (original?.malformed) return false;
    if (!original?.progress) return true;
    if (params.handledWithoutTurn) {
        await settleUnacceptedSessionInputReplyInTx(tx, params.sessionId, params.localId,
            params.localCommandFailure ? 'failed' : 'terminal_no_result', params.localCommandFailure);
        return true;
    }
    if (!params.acceptedTurnId || original.progress.acceptedTurnId && original.progress.acceptedTurnId !== params.acceptedTurnId) return false;
    await writeOriginal(tx, original, { ...original.progress, acceptedTurnId: params.acceptedTurnId });
    return true;
}

async function canRead(tx: Tx, accountId: string, sessionId: string, authentication: SessionAccessAuthentication): Promise<boolean> {
    return (await resolveSessionAccessForOperation(tx, { accountId, sessionId, authentication, capability: 'readTranscript' })).status === 'allowed';
}

/** Original answer routing is not a grant to the source transcript. */
export async function isSessionInputReplySourceCurrentInTx(tx: Tx, accountId: string, progress: SessionMessageReplyProgressV1,
    authentication?: SessionAccessAuthentication,
    humanRequest?: Readonly<{ requesterAccountId: string | null; sessionId: string }>): Promise<boolean> {
    if (progress.humanOrigin) {
        const requesterAccountId = humanRequest ? humanRequest.requesterAccountId : accountId;
        if (!requesterAccountId) return false;
        const requesterAuthentication = requesterAccountId === accountId ? authentication : backgroundDeliveryAuthentication();
        return await isHumanReplyDestinationCurrentInTx(tx, requesterAccountId, progress.humanOrigin.sessionId, requesterAuthentication)
            && (!humanRequest || (await mayInjectResourceContextInTx(tx, {
                configuringAccountId: requesterAccountId, authentication: requesterAuthentication ?? backgroundDeliveryAuthentication(),
                source: { kind: 'session', sessionId: humanRequest.sessionId },
                destination: { kind: 'session', sessionId: progress.humanOrigin.sessionId },
            })).ok);
    }
    if (progress.discussion) return isDiscussionReplyDestinationCurrentInTx(tx, { accountId, discussion: progress.discussion, workflow: progress.workflow });
    if (!progress.sourceSession) return true;
    return isSessionInputSourceCurrentInTx(tx, accountId, progress.sourceSession);
}

async function isHumanReplyDestinationCurrentInTx(tx: Tx, accountId: string, sessionId: string,
    authentication: SessionAccessAuthentication = backgroundDeliveryAuthentication()): Promise<boolean> {
    const source = await tx.session.findUnique({ where: { id: sessionId },
        select: { accountId: true, archivedAt: true, account: { select: { status: true } } } });
    return source?.accountId === accountId && source.archivedAt === null && source.account.status === 'active'
        && (await resolveSessionAccessForOperation(tx, { accountId, sessionId, authentication, capability: 'submitAgentInput' })).status === 'allowed';
}

/** The trusted Workflow host validates sealed execution bindings; the Home owns its durable index and live resource admission. */
async function readWorkflowReplyInvocationInTx(tx: Tx, accountId: string, workflow: SessionInputWorkflowV2) {
    return tx.workflowRunInvocation.findFirst({ where: { id: workflow.invocationRecordId, runId: workflow.runId,
        run: { accountId, workflowAcceptedSnapshotEnvelope: { not: null } } }, select: { attempt: true, lifecycle: true } });
}

/** Consume the original audience and distinguish optional context from answer custody. */
function readDiscussionQuestionReplyDisposition(
    snapshot: StoredDiscussionMessageAddressing,
    discussion: DiscussionAddressingV1,
    answerPolicy: string,
): 'return_pending' | 'observing' | null {
    const { participantSessionId } = discussion;
    if (snapshot.throughSeq !== discussion.throughSeq || !snapshot.participantSessionIds.includes(participantSessionId)) return null;
    if (snapshot.informationalSessionIds?.includes(participantSessionId)) return 'observing';
    return snapshot.watcherSessionIds?.includes(participantSessionId) && answerPolicy !== 'watches_and_speaks_up'
        ? null : 'return_pending';
}

/** Shared producer attribution check for non-workflow Discussion return admission. Information that claims no cause has none to match. */
function isDiscussionQuestionProducerMatchingSourceSession(
    producerV1: unknown,
    sourceSession: SessionInputSourceSessionV1 | undefined,
    disposition: 'return_pending' | 'observing',
): boolean {
    if (disposition === 'observing' && sourceSession === undefined) return true;
    const producer = producerV1 == null ? null : DiscussionProducerV1StoredSchema.safeParse(producerV1);
    return !(producer && !producer.success)
        && isDeepStrictEqual(
            producer?.success && producer.data.kind === 'agent' ? producer.data.sourceSession : undefined,
            sourceSession,
        );
}

/**
 * Transaction-local Discussion reply destination admission prepared once for one
 * `(accountId, destinationSessionId)` across a set of Discussions.
 */
export type PreparedDiscussionReplyDestinations = Readonly<{
    accountId: string;
    destinationSessionId: string;
    participantAnswerPolicyByDiscussionId: ReadonlyMap<string, string>;
}>;

/**
 * Batch-admits Discussion-level reply destinations for one `(accountId, destinationSessionId)`
 * using the exact same participant, Discussion key readiness, and resource-context disclosure
 * owners as `isDiscussionReplyDestinationCurrentInTx`.
 */
export async function prepareDiscussionReplyDestinationsInTx(tx: Tx, params: Readonly<{
    accountId: string;
    destinationSessionId: string;
    discussionIds: readonly string[];
    authentication?: SessionAccessAuthentication;
}>): Promise<PreparedDiscussionReplyDestinations> {
    const empty: PreparedDiscussionReplyDestinations = {
        accountId: params.accountId,
        destinationSessionId: params.destinationSessionId,
        participantAnswerPolicyByDiscussionId: new Map(),
    };
    const uniqueDiscussionIds = [...new Set(params.discussionIds)];
    if (uniqueDiscussionIds.length === 0) return empty;
    const authentication = params.authentication ?? backgroundDeliveryAuthentication();

    const candidatePolicyByDiscussionId = new Map<string, string>();
    let destinationRuntimeAccountId: string | null = null;
    for (const ids of portableQueryChunks({ values: uniqueDiscussionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const participants = await tx.discussionParticipant.findMany({
            where: { sessionId: params.destinationSessionId, discussionId: { in: [...ids] } },
            select: {
                discussionId: true,
                answerPolicy: true,
                removedAt: true,
                discussion: { select: { archivedAt: true } },
                session: {
                    select: {
                        id: true,
                        accountId: true,
                        archivedAt: true,
                        publicShare: { select: { expiresAt: true } },
                    },
                },
            },
        });
        for (const participant of participants) {
            if (participant.removedAt !== null
                || !discussionParticipantCanAnswerV1(participant.answerPolicy)
                || participant.discussion.archivedAt !== null
                || !participant.session
                || participant.session.accountId !== params.accountId
                || participant.session.archivedAt !== null
                || isPublicSessionShareActive(participant.session.publicShare)) {
                continue;
            }
            destinationRuntimeAccountId = participant.session.accountId;
            candidatePolicyByDiscussionId.set(participant.discussionId, participant.answerPolicy);
        }
    }
    const candidateDiscussionIds = [...candidatePolicyByDiscussionId.keys()];
    if (candidateDiscussionIds.length === 0 || destinationRuntimeAccountId === null) return empty;

    const configuringSessionAccess = await resolveEffectiveSessionAccessForSessionsInTx(tx, {
        accountId: params.accountId,
        sessionIds: [params.destinationSessionId],
        authentication,
    });
    if (configuringSessionAccess.get(params.destinationSessionId)?.capabilities.submitAgentInput !== true) {
        return empty;
    }

    const writableDiscussionIds: string[] = [];
    for (const ids of portableQueryChunks({ values: candidateDiscussionIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        const contexts = await resolveDiscussionContextsInTx(tx, {
            discussionIds: [...ids],
            accountId: params.accountId,
            authentication,
        });
        for (const discussionId of ids) {
            const context = contexts.get(discussionId);
            if (context?.keyReadiness && context.access.level !== 'view') {
                writableDiscussionIds.push(discussionId);
            }
        }
    }
    if (writableDiscussionIds.length === 0) return empty;

    const audienceBySession = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
        sessionIds: [params.destinationSessionId],
    });

    const audience = audienceBySession.get(params.destinationSessionId) ?? [];
    const sourceResources = await discussionContextStorageAdapter.readAccessFactsBatchInTx(tx, writableDiscussionIds);
    const participantAnswerPolicyByDiscussionId = new Map<string, string>();
    for (const discussionId of writableDiscussionIds) {
        const sourceFacts = sourceResources.get(discussionId);
        if (!sourceFacts) continue;
        if (resolveResourceGrantAccessFromFacts(sourceFacts, destinationRuntimeAccountId) === null) continue;
        if (!audience.every(memberAccountId => resolveResourceGrantAccessFromFacts(sourceFacts, memberAccountId) !== null)) continue;
        participantAnswerPolicyByDiscussionId.set(discussionId, candidatePolicyByDiscussionId.get(discussionId)!);
    }
    return {
        accountId: params.accountId,
        destinationSessionId: params.destinationSessionId,
        participantAnswerPolicyByDiscussionId,
    };
}

/** Evaluates per-message Discussion return progress against a batch-admitted destination context. */
export function createPreparedDiscussionInputReplyProgress(
    prepared: PreparedDiscussionReplyDestinations,
    params: Readonly<{
        reply: Readonly<{
            mode: 'return';
            discussion: DiscussionAddressingV1;
            sourceSession?: SessionInputSourceSessionV1;
        }>;
        question: Readonly<{
            id: string;
            discussionId: string;
            seq: number;
            addressingV1: StoredDiscussionMessageAddressing;
            producerV1: unknown;
        }>;
    }>,
): SessionMessageReplyProgressV1 | null {
    const { discussion } = params.reply;
    if (discussion.participantSessionId !== prepared.destinationSessionId) return null;
    const answerPolicy = prepared.participantAnswerPolicyByDiscussionId.get(discussion.discussionId);
    if (answerPolicy === undefined) return null;
    if (params.question.id !== discussion.messageId || params.question.discussionId !== discussion.discussionId) return null;
    if (params.question.seq !== discussion.throughSeq) return null;
    const disposition = readDiscussionQuestionReplyDisposition(params.question.addressingV1, discussion, answerPolicy);
    if (!disposition || !isDiscussionQuestionProducerMatchingSourceSession(params.question.producerV1, params.reply.sourceSession, disposition)) return null;
    return { v: 1, ...params.reply, disposition };
}

/** Ordinary asks consume the addressed snapshot; accepted Workflow leaves consume their existing invocation authority. */
export async function isDiscussionReplyDestinationCurrentInTx(tx: Tx, params: Readonly<{
    accountId: string; discussion: DiscussionAddressingV1; authentication?: SessionAccessAuthentication; workflow?: SessionInputWorkflowV2;
}>): Promise<boolean> {
    return await readDiscussionReplyDestinationAdmissionInTx(tx, params, false) !== null;
}

/** Retained original reads preserve custody; only write admission requires a live participant Session. */
async function readDiscussionReplyDestinationAdmissionInTx(tx: Tx, params: Readonly<{
    accountId: string; discussion: DiscussionAddressingV1; authentication?: SessionAccessAuthentication; workflow?: SessionInputWorkflowV2;
}>, readRetainedCustody: boolean): Promise<Readonly<{
    disposition: 'return_pending' | 'observing'; producerV1: unknown; verifiedPersonQuestion?: true; postsOnlyApproved?: true;
}> | null> {
    const { discussion } = params;
    const authentication = params.authentication ?? backgroundDeliveryAuthentication();
    const question = await tx.discussionMessage.findFirst({ where: { id: discussion.messageId, discussionId: discussion.discussionId },
        select: { seq: true, addressingV1: true, producerV1: true } });
    const participant = await tx.discussionParticipant.findUnique({ where: { discussionId_sessionId: {
        discussionId: discussion.discussionId, sessionId: discussion.participantSessionId,
    } }, select: { answerPolicy: true, removedAt: true, session: { select: { accountId: true, archivedAt: true, originKind: true, originRunId: true } } } });
    const resource = await tx.discussion.findUnique({ where: { id: discussion.discussionId }, select: { archivedAt: true } });
    const context = await resolveDiscussionContextInTx(tx, { discussionId: discussion.discussionId, accountId: params.accountId, authentication });
    const workflowInvocation = params.workflow ? await readWorkflowReplyInvocationInTx(tx, params.accountId, params.workflow) : null;
    const session = participant?.session ?? (params.workflow ? await tx.session.findUnique({ where: { id: discussion.participantSessionId },
        select: { accountId: true, archivedAt: true, originKind: true, originRunId: true } }) : null);
    if (!question || question.seq !== discussion.throughSeq
        || participant && (participant.removedAt !== null
            || !discussionParticipantCanAnswerV1(participant.answerPolicy))
        // A removed selected Session is not an implicit Workflow leaf. The
        // native birth owner already binds legitimate implicit leaves to this Run.
        || !participant && params.workflow && (session?.originKind !== 'run_step' || session.originRunId !== params.workflow.runId)
        || session?.accountId !== params.accountId || !readRetainedCustody && session.archivedAt !== null
        || !resource || resource.archivedAt !== null || !context?.keyReadiness || context.access.level === 'view') return null;
    const addressing = params.workflow ? null : StoredDiscussionMessageAddressingSchema.safeParse(question.addressingV1);
    const disposition = params.workflow ? (workflowInvocation ? 'observing' : null)
        : participant && addressing?.success && readDiscussionQuestionReplyDisposition(addressing.data, discussion, participant.answerPolicy);
    if (!disposition || !(await mayInjectResourceContextInTx(tx, { configuringAccountId: params.accountId, authentication,
        source: { kind: 'resource', resourceId: discussion.discussionId, adapter: discussionContextStorageAdapter },
        destination: { kind: 'session', sessionId: discussion.participantSessionId } })).ok) return null;
    return { disposition, producerV1: question.producerV1,
        ...(participant?.answerPolicy === 'drafts_for_approval' ? { postsOnlyApproved: true as const } : {}),
        ...(question.producerV1 == null && addressing?.success
            && addressing.data.directlyAddressedByPersonSessionIds?.includes(discussion.participantSessionId)
            ? { verifiedPersonQuestion: true as const } : {}) };
}

/** The end of a reply that carries no answer, by its code only. */
export function sessionMessageReplyEnd(kind: Exclude<SessionMessageReplyOutcomeV1['kind'], 'answer'>): SessionMessageReplyOutcomeV1 {
    return kind === 'failed' ? { kind } : kind === 'cancelled' ? { kind } : { kind };
}

function isSessionReplyOutcomeWithoutTurn(outcome: SessionMessageReplyOutcomeV1 | undefined): boolean {
    return outcome?.kind === 'failed' || outcome?.kind === 'cancelled' || outcome?.kind === 'terminal_no_result';
}

/** The Session finished its answer to a Discussion's question, and nothing has published, declined or asked about it yet. */
export function isDiscussionAnswerUndecided(progress: SessionMessageReplyProgressV1): boolean {
    return progress.mode === 'return' && progress.discussion !== undefined && progress.workflow === undefined
        && progress.disposition === 'return_pending' && progress.acceptedTurnId !== undefined
        && progress.outcome?.kind === 'answer' && 'result' in progress.outcome && progress.returnPublication === undefined;
}

/** Only protected original custody can classify a Discussion publication as an informational return. */
export async function readSessionInputDiscussionReplyReturnInTx(tx: Tx, params: Readonly<{
    accountId: string; sessionId: string; requestLocalId: string; acceptedTurnId?: string;
    discussionId: string; parentMessageId: string; localId: string; workflow?: SessionMessageDiscussionReplyReturnV1['workflow'];
}>): Promise<SessionMessageReplyProgressV1 | null> {
    const original = await readOriginal(tx, params.sessionId, params.requestLocalId);
    const progress = original?.progress;
    const workflow = progress?.workflow;
    const invocation = workflow && params.workflow ? await readWorkflowReplyInvocationInTx(tx, params.accountId, workflow) : null;
    const workflowReturn = workflow !== undefined && params.workflow !== undefined && progress?.mode === 'wait'
        && params.workflow.runId === workflow.runId && params.workflow.invocationRecordId === workflow.invocationRecordId
        && params.requestLocalId === deriveWorkflowSessionInputLocalIdV2(workflow)
        && (invocation?.lifecycle === 'completed' || invocation?.lifecycle === 'failed' || invocation?.lifecycle === 'cancelled')
        && invocation.attempt.toString() === params.workflow.invocationAttempt
        && progress.outcome !== undefined;
    if (!progress?.discussion || (workflow ? !workflowReturn : progress.mode !== 'return' || params.workflow !== undefined)
        || progress.discussion.participantSessionId !== params.sessionId || progress.discussion.discussionId !== params.discussionId
        || progress.discussion.messageId !== params.parentMessageId || progress.acceptedTurnId !== params.acceptedTurnId
        || !params.acceptedTurnId && !isSessionReplyOutcomeWithoutTurn(progress.outcome)
        || !(workflowReturn ? ['observing', 'inline', 'returned'] : ['return_pending', 'returned']).includes(progress.disposition)
        || params.localId !== deriveSessionMessageReplyReturnLocalIdV1({ sessionId: params.sessionId,
            localId: params.requestLocalId, acceptedTurnId: params.acceptedTurnId })
        || !await isDiscussionReplyDestinationCurrentInTx(tx, { accountId: params.accountId, discussion: progress.discussion, workflow })) return null;
    // The accepted Workflow result owns the outward terminal fact, even when
    // its native turn completed before result validation failed or Stop won.
    return workflowReturn && (invocation?.lifecycle === 'failed' || invocation?.lifecycle === 'cancelled')
        ? { ...progress, outcome: sessionMessageReplyEnd(invocation.lifecycle) } : progress;
}

/** Called by the sole Discussion writer inside its publication transaction, never by a caller ACK. */
export async function settleSessionInputDiscussionReplyReturnInTx(tx: Tx, params: Readonly<{
    accountId: string; sessionId: string; requestLocalId: string; acceptedTurnId?: string;
    publicationRef: DiscussionMessageRefV1; localId: string; workflow?: SessionMessageDiscussionReplyReturnV1['workflow'];
    outcome: SessionMessageReplyOutcomeV1;
}>): Promise<boolean> {
    const original = await readOriginal(tx, params.sessionId, params.requestLocalId);
    const progress = original?.progress;
    if (!original || !progress?.discussion || !await readSessionInputDiscussionReplyReturnInTx(tx, {
        ...params, discussionId: params.publicationRef.discussion.discussionId, parentMessageId: progress.discussion.messageId,
    })) return false;
    if (progress.outcome?.kind === 'answer' && 'publicationRef' in progress.outcome
        && !isDeepStrictEqual(progress.outcome.publicationRef, params.publicationRef)) return false;
    const { returnPublication: _publication, ...captured } = progress;
    await writeOriginal(tx, original, { ...captured, outcome: params.outcome,
        disposition: 'returned', returnedInputLocalId: params.localId });
    return true;
}

/** Removal/archive withdraws outstanding obligations in their original custody, so reinvitation cannot revive them. */
export async function withdrawDiscussionInputRepliesInTx(tx: Tx, params: Readonly<{
    discussionId: string; participantSessionId?: string;
}>): Promise<void> {
    const sessionIds = params.participantSessionId ? [params.participantSessionId]
        : (await tx.discussionParticipant.findMany({ where: { discussionId: params.discussionId }, select: { sessionId: true } }))
            .flatMap(row => row.sessionId ? [row.sessionId] : []);
    if (!sessionIds.length) return;
    const uniqueSessionIds = [...new Set(sessionIds)];
    const pending: Array<{ sessionId: string; localId: string | null }> = [];
    const messages: Array<{ sessionId: string; localId: string | null }> = [];
    for (const chunk of portableQueryChunks({ values: uniqueSessionIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const where = { sessionId: { in: [...chunk] }, replyDisposition: { in: ['observing', 'return_pending', 'inline'] } };
        const pendingChunk = await tx.sessionPendingMessage.findMany({ where, select: { sessionId: true, localId: true } });
        const messagesChunk = await tx.sessionMessage.findMany({ where, select: { sessionId: true, localId: true } });
        pending.push(...pendingChunk);
        messages.push(...messagesChunk);
    }
    const keys: ReplyKey[] = [];
    const seen = new Set<string>();
    for (const row of [...pending, ...messages]) {
        if (!row.localId) continue;
        const identity = { sessionId: row.sessionId, localId: row.localId };
        const key = replyKey(identity);
        if (seen.has(key)) continue;
        seen.add(key);
        keys.push(identity);
    }
    if (keys.length === 0) return;
    const originals = await readOriginals(tx, keys);
    for (const identity of keys) {
        const original = originals.get(replyKey(identity));
        if (!original?.progress?.discussion || original.progress.discussion.discussionId !== params.discussionId) continue;
        if (original.progress.disposition === 'inline' && !original.progress.workflow) continue;
        await writeOriginal(tx, original, { ...original.progress, disposition: 'released',
            outcome: original.progress.outcome ?? { kind: 'cancelled' } });
    }
}

type SourceInputCurrentnessRow = Readonly<{
    seq: number;
    targetExecutionRunId: string | null;
    acceptedTurnId: string | null;
    session: Readonly<{ accountId: string; archivedAt: Date | null; account: Readonly<{ status: string }> }>;
}>;

type SourceTurnCurrentnessRow = Readonly<{
    transcriptAnchorsJson: string | null;
    session: Readonly<{ accountId: string; archivedAt: Date | null; account: Readonly<{ status: string }> }>;
}>;

type SessionInputSourceTurn = Pick<SessionInputSourceSessionV1, 'sourceSessionId' | 'sourceTurnId' | 'sourceInputId'>;

function evaluateSessionInputSourceCurrent(
    accountId: string,
    sourceSession: SessionInputSourceTurn,
    sourceInput: SourceInputCurrentnessRow | null | undefined,
    sourceTurn: SourceTurnCurrentnessRow | null | undefined,
): boolean {
    if (sourceInput?.targetExecutionRunId && sourceInput.acceptedTurnId !== sourceSession.sourceTurnId) return false;
    if (sourceInput?.acceptedTurnId && sourceInput.acceptedTurnId !== sourceSession.sourceTurnId) return false;
    if (sourceTurn) {
        // Accepted input custody binds ordinary native turns before their
        // transcript anchors publish. Historical inputs without that binding
        // still require the exact transcript correspondence below.
        if (sourceSession.sourceInputId && !sourceInput?.targetExecutionRunId
            && sourceInput?.acceptedTurnId !== sourceSession.sourceTurnId) {
            const anchors = parseStoredSessionTurnTranscriptAnchors(sourceTurn.transcriptAnchorsJson);
            if (!sourceInput || !(anchors?.startUserMessageSeq === sourceInput.seq || anchors?.userMessageSeqs?.includes(sourceInput.seq))) return false;
        }
        return sourceTurn.session.accountId === accountId && sourceTurn.session.archivedAt === null && sourceTurn.session.account.status === 'active';
    }
    if (!sourceSession.sourceInputId) return false;
    return sourceInput?.targetExecutionRunId != null && sourceInput.acceptedTurnId === sourceSession.sourceTurnId
        && sourceInput.session.accountId === accountId && sourceInput.session.archivedAt === null && sourceInput.session.account.status === 'active';
}

/** One current causal-Session check for input custody and trusted resource publication. */
export async function isSessionInputSourceCurrentInTx(tx: Tx, accountId: string, sourceSession: SessionInputSourceSessionV1): Promise<boolean> {
    const sourceInput = sourceSession.sourceInputId ? await tx.sessionMessage.findUnique({ where: { sessionId_localId: {
        sessionId: sourceSession.sourceSessionId, localId: sourceSession.sourceInputId,
    } }, select: { seq: true, targetExecutionRunId: true, acceptedTurnId: true,
        session: { select: { accountId: true, archivedAt: true, account: { select: { status: true } } } } } }) : null;
    if (sourceInput?.targetExecutionRunId && sourceInput.acceptedTurnId !== sourceSession.sourceTurnId) return false;
    if (sourceInput?.acceptedTurnId && sourceInput.acceptedTurnId !== sourceSession.sourceTurnId) return false;
    const source = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: {
        sessionId: sourceSession.sourceSessionId, turnId: sourceSession.sourceTurnId,
    } }, select: { transcriptAnchorsJson: true, session: { select: { accountId: true, archivedAt: true, account: { select: { status: true } } } } } });
    return evaluateSessionInputSourceCurrent(accountId, sourceSession, sourceInput, source);
}

async function resolveReturnExecutionRunIdInTx(tx: Tx, progress: SessionMessageReplyProgressV1): Promise<string | null> {
    if (progress.discussion) return null;
    if (!progress.sourceSession?.sourceInputId) return null;
    const source = await tx.sessionMessage.findUnique({ where: { sessionId_localId: {
        sessionId: progress.sourceSession.sourceSessionId, localId: progress.sourceSession.sourceInputId,
    } }, select: { targetExecutionRunId: true, acceptedTurnId: true } });
    return source?.acceptedTurnId === progress.sourceSession.sourceTurnId ? source.targetExecutionRunId : null;
}

const sourceInputBatchSelect = {
    sessionId: true, localId: true, seq: true, targetExecutionRunId: true, acceptedTurnId: true,
    session: { select: { accountId: true, archivedAt: true, account: { select: { status: true } } } },
} as const;
const sourceTurnBatchSelect = {
    sessionId: true, turnId: true, transcriptAnchorsJson: true,
    session: { select: { accountId: true, archivedAt: true, account: { select: { status: true } } } },
} as const;

async function preloadSessionInputSourcesInTx(tx: Tx, sources: readonly SessionInputSourceTurn[]): Promise<Readonly<{
    inputsByKey: ReadonlyMap<string, SourceInputCurrentnessRow>;
    turnsByKey: ReadonlyMap<string, SourceTurnCurrentnessRow>;
}>> {
    const inputsByKey = new Map<string, SourceInputCurrentnessRow>();
    const turnsByKey = new Map<string, SourceTurnCurrentnessRow>();
    const uniqueInputs = [...new Map(
        sources.flatMap(source => source.sourceInputId
            ? [[replyKey({ sessionId: source.sourceSessionId, localId: source.sourceInputId }),
                { sessionId: source.sourceSessionId, localId: source.sourceInputId }] as const]
            : []),
    ).values()];
    const uniqueTurns = [...new Map(
        sources.map(source => [JSON.stringify([source.sourceSessionId, source.sourceTurnId]),
            { sessionId: source.sourceSessionId, turnId: source.sourceTurnId }] as const),
    ).values()];
    for (const chunk of portableQueryChunks({ values: uniqueInputs, bindingsPerValue: 2, fixedBindings: 1 })) {
        const rows = await tx.sessionMessage.findMany({
            where: {
                sessionId: { in: [...new Set(chunk.map(item => item.sessionId))] },
                localId: { in: [...new Set(chunk.map(item => item.localId))] },
            },
            select: sourceInputBatchSelect,
        });
        for (const row of rows) {
            if (row.localId !== null) inputsByKey.set(replyKey({ sessionId: row.sessionId, localId: row.localId }), row);
        }
    }
    for (const chunk of portableQueryChunks({ values: uniqueTurns, bindingsPerValue: 2, fixedBindings: 1 })) {
        const rows = await tx.sessionTurn.findMany({
            where: {
                sessionId: { in: [...new Set(chunk.map(item => item.sessionId))] },
                turnId: { in: [...new Set(chunk.map(item => item.turnId))] },
            },
            select: sourceTurnBatchSelect,
        });
        for (const row of rows) {
            turnsByKey.set(JSON.stringify([row.sessionId, row.turnId]), row);
        }
    }
    return { inputsByKey, turnsByKey };
}

/** Resolve the provider identity behind each retained source, using the same exact input and Turn custody as replies. */
export async function readSessionInputSourceExecutionRunIdsInTx(
    tx: Tx, accountId: string, sources: readonly SessionInputSourceTurn[],
): Promise<ReadonlyMap<SessionInputSourceTurn, string | null>> {
    const { inputsByKey, turnsByKey } = await preloadSessionInputSourcesInTx(tx, sources);
    const runIds = new Map<SessionInputSourceTurn, string | null>();
    for (const source of sources) {
        const input = source.sourceInputId
            ? inputsByKey.get(replyKey({ sessionId: source.sourceSessionId, localId: source.sourceInputId }))
            : undefined;
        const turn = turnsByKey.get(JSON.stringify([source.sourceSessionId, source.sourceTurnId]));
        if (!evaluateSessionInputSourceCurrent(accountId, source, input, turn)) continue;
        if (input && (input.session.accountId !== accountId || (turn && input.targetExecutionRunId !== null))) continue;
        runIds.set(source, input?.targetExecutionRunId ?? null);
    }
    return runIds;
}

type SingleReplyReadParams = Readonly<{
    accountId: string; sessionId: string; localId: string; authentication: SessionAccessAuthentication;
    includePublicationFacts?: boolean;
    observePublisherLoss?: boolean;
}>;

/** An observer can leave a stalled turn while its reply custody remains open for recovery. */
async function observeReplyInTx(tx: Tx, params: SingleReplyReadParams,
    reply: SessionMessageReplyReadResultV1): Promise<SessionMessageReplyReadResultV1> {
    if (!params.observePublisherLoss || reply.status !== 'available' || reply.recipient || reply.sidechainId
        || reply.progress.mode !== 'wait' || reply.progress.outcome || !reply.progress.acceptedTurnId) return reply;
    const session = await tx.session.findUnique({ where: { id: params.sessionId },
        select: { active: true, archivedAt: true, lastActiveAt: true, latestTurnId: true, latestTurnStatus: true } });
    if (!session || session.archivedAt || session.latestTurnId !== reply.progress.acceptedTurnId
        || !isProjectedSessionStalledV1(session)) return reply;

    return { ...reply, progress: { ...reply.progress, outcome: { kind: 'failed', runtimeIssueV1: {
        v: 1, scope: 'primary_session', status: 'failed', source: 'stream_error',
        code: SESSION_HOST_LOST_TURN_ISSUE_CODE, occurredAt: session.lastActiveAt.getTime(),
    } } } };
}

/** Observation never consumes an outcome or changes a disposition. */
export async function readSessionMessageReplyInTx(tx: Tx, params: SingleReplyReadParams): Promise<SessionMessageReplyReadResultV1> {
    const { reply } = (await readSessionMessageRepliesInTx(tx, { ...params, requests: [params] }))[0]!;
    return observeReplyInTx(tx, params, reply);
}

/** A held `?wait=settled` read admits Session access once and re-reads custody with that admitted access. */
export async function admitSessionMessageReplyReadInTx(tx: Tx, params: SingleReplyReadParams
): Promise<Readonly<{ reply: SessionMessageReplyReadResultV1; reread: (tx: Tx) => Promise<SessionMessageReplyReadResultV1> }>> {
    const replyParams = { ...params, requests: [params] };
    const access = await resolveEffectiveSessionAccessForSessionsInTx(tx, { ...params, sessionIds: [params.sessionId] });
    const read = async (reader: Tx) => {
        const { reply } = (await readSessionMessageRepliesWithAccessInTx(reader, replyParams, access))[0]!;
        return observeReplyInTx(reader, params, reply);
    };
    return { reply: await read(tx), reread: read };
}

type ReplyReadParams = Readonly<{
    accountId: string; requests: readonly ReplyKey[]; authentication: SessionAccessAuthentication;
    /** Recovery additionally requires original-input custody; Machine admission stays with its caller. */
    recoveryMachineId?: string;
    includePublicationFacts?: boolean;
    /** Optional preloaded originals from the same transaction snapshot. */
    preloadedOriginals?: ReadonlyMap<string, Original>;
}>;

/** Single and batch transports share original custody and one snapshot's exact access/currentness facts. */
export async function readSessionMessageRepliesInTx(tx: Tx, params: ReplyReadParams): Promise<Array<ReplyKey & { reply: SessionMessageReplyReadResultV1 }>> {
    if (!params.requests.length) return [];
    const access = await resolveEffectiveSessionAccessForSessionsInTx(tx, { ...params,
        sessionIds: params.requests.map(key => key.sessionId) });
    return readSessionMessageRepliesWithAccessInTx(tx, params, access);
}

/** Recovery may already have admitted access before listing its cursor; reuse that same snapshot. */
async function readSessionMessageRepliesWithAccessInTx(tx: Tx, params: ReplyReadParams,
    access: ReadonlyMap<string, EffectiveSessionAccess>): Promise<Array<ReplyKey & { reply: SessionMessageReplyReadResultV1 }>> {
    const readableKeys = params.requests.filter(key => access.get(key.sessionId)?.capabilities.readTranscript);
    const missingKeys = params.preloadedOriginals
        ? readableKeys.filter(key => !params.preloadedOriginals!.has(replyKey(key)))
        : readableKeys;
    const loadedOriginals = missingKeys.length > 0 ? await readOriginals(tx, missingKeys) : new Map<string, Original>();
    const originals = params.preloadedOriginals
        ? new Map<string, Original>([
            ...readableKeys.flatMap(key => {
                const k = replyKey(key);
                const found = params.preloadedOriginals!.get(k);
                return found ? [[k, found] as const] : [];
            }),
            ...loadedOriginals,
        ])
        : loadedOriginals;
    const batchSourceSessions: SessionInputSourceSessionV1[] = [];
    for (const original of originals.values()) {
        const progress = original.progress;
        if (original.malformed || !progress?.sourceSession || progress.humanOrigin || progress.discussion) continue;
        const admittedSource = readAdmittedAccountAgentReturnSource(progress, original.requesterAccountId);
        if (!admittedSource || readRequesterAgentReturnSource(original, params.accountId, params.authentication)) {
            batchSourceSessions.push(progress.sourceSession);
        }
    }
    const preloadedSources = batchSourceSessions.length > 0
        ? await preloadSessionInputSourcesInTx(tx, batchSourceSessions)
        : null;
    // These are shared decisions inside this read snapshot, not retained result caches.
    const currentness = new Map<string, Promise<Readonly<{ current: boolean; verifiedPersonQuestion?: true; postsOnlyApproved?: true }>>>();
    const returnRecipients = new Map<string, Promise<string | null>>();
    const read = async (key: ReplyKey): Promise<SessionMessageReplyReadResultV1> => {
        const original = originals.get(replyKey(key));
        if (!original || original.malformed) return { v: 1, status: 'unavailable' };
        if (params.recoveryMachineId !== undefined && !await canRecoverOriginalReplyInTx(tx, original,
            { accountId: params.accountId, machineId: params.recoveryMachineId }, access.get(key.sessionId)?.level === 'owner')) {
            return { v: 1, status: 'unavailable' };
        }
        const progress = original.progress;
        if (!progress) return { v: 1, status: 'none' };
        const outcome = progress.outcome;
        const issue = outcome?.kind === 'failed' ? outcome.runtimeIssueV1 : undefined;
        const recipientIssue = projectSessionRuntimeIssueForRecipientV1(issue, access.get(key.sessionId)?.level === 'owner');
        const visibleProgress = outcome?.kind === 'failed' && recipientIssue !== issue
            ? { ...progress, outcome: recipientIssue ? { kind: 'failed' as const, runtimeIssueV1: recipientIssue } : { kind: 'failed' as const } }
            : progress;
        const retainedWorkflowCustody = progress.mode === 'wait' && progress.workflow !== undefined
            && progress.outcome !== undefined && progress.discussion?.participantSessionId === key.sessionId
            && key.localId === deriveWorkflowSessionInputLocalIdV2(progress.workflow);
        const admittedSource = readAdmittedAccountAgentReturnSource(progress, original.requesterAccountId);
        if (admittedSource && !readRequesterAgentReturnSource(original, params.accountId, params.authentication)) {
            if (access.get(key.sessionId)?.level !== 'owner') return { v: 1, status: 'unavailable' };
            return { v: 1, status: 'available', progress: projectAgentReturnForAnsweringSession(visibleProgress),
                ...(original.targetExecutionRunId ? { recipient: { kind: 'execution_run', runId: original.targetExecutionRunId } as const } : {}),
                ...(original.sidechainId ? { sidechainId: original.sidechainId } : {}) };
        }
        const sourceSession = !progress.humanOrigin && !progress.discussion ? progress.sourceSession : undefined;
        if (sourceSession && preloadedSources) {
            const sourceInput = sourceSession.sourceInputId
                ? preloadedSources.inputsByKey.get(replyKey({ sessionId: sourceSession.sourceSessionId, localId: sourceSession.sourceInputId }))
                : undefined;
            const sourceTurn = preloadedSources.turnsByKey.get(JSON.stringify([sourceSession.sourceSessionId, sourceSession.sourceTurnId]));
            if (!admittedSource && !evaluateSessionInputSourceCurrent(params.accountId, sourceSession, sourceInput, sourceTurn)) {
                return { v: 1, status: 'unavailable' };
            }
            const returnExecutionRunId = sourceInput?.acceptedTurnId === sourceSession.sourceTurnId
                ? sourceInput.targetExecutionRunId : null;
            return { v: 1, status: 'available', progress: visibleProgress,
                ...(original.targetExecutionRunId ? { recipient: { kind: 'execution_run', runId: original.targetExecutionRunId } as const } : {}),
                ...(returnExecutionRunId ? { returnRecipient: { kind: 'execution_run', runId: returnExecutionRunId } as const } : {}),
                ...(original.sidechainId ? { sidechainId: original.sidechainId } : {}) };
        }
        const sourceKey = JSON.stringify(progress.humanOrigin
            ? ['human', progress.humanOrigin.sessionId, original.requesterAccountId, original.sessionId]
            : progress.discussion ? ['discussion', progress.discussion, progress.workflow, retainedWorkflowCustody]
                : ['session', progress.sourceSession]);
        let current = currentness.get(sourceKey);
        if (!current) {
            current = progress.discussion && (retainedWorkflowCustody || !progress.humanOrigin)
                ? readDiscussionReplyDestinationAdmissionInTx(tx, { accountId: params.accountId,
                    discussion: progress.discussion, workflow: progress.workflow }, retainedWorkflowCustody)
                    .then(admission => ({ current: admission !== null, verifiedPersonQuestion: admission?.verifiedPersonQuestion,
                        postsOnlyApproved: admission?.postsOnlyApproved }))
                : isSessionInputReplySourceCurrentInTx(tx, params.accountId, progress, params.authentication,
                    { requesterAccountId: original.requesterAccountId, sessionId: original.sessionId }).then(current => ({ current }));
            currentness.set(sourceKey, current);
        }
        const admission = await current;
        if (!admission.current) return { v: 1, status: 'unavailable' };
        const recipientKey = JSON.stringify(progress.discussion ? null : progress.sourceSession ?? null);
        let recipient = returnRecipients.get(recipientKey);
        if (!recipient) {
            recipient = resolveReturnExecutionRunIdInTx(tx, progress);
            returnRecipients.set(recipientKey, recipient);
        }
        const returnExecutionRunId = await recipient;
        const isUnambiguousPersonAnswer = params.includePublicationFacts && admission.verifiedPersonQuestion
            && progress.outcome?.kind === 'answer' && 'result' in progress.outcome && progress.acceptedTurnId
            && await hasOnlyOriginalTurnInputInTx(tx, original, progress.acceptedTurnId);
        return { v: 1, status: 'available', progress: visibleProgress,
            ...(isUnambiguousPersonAnswer ? { verifiedPersonQuestion: true as const } : {}),
            ...(admission.postsOnlyApproved && isDiscussionAnswerUndecided(progress) ? { awaitsPersonReview: true as const } : {}),
            ...(original.targetExecutionRunId ? { recipient: { kind: 'execution_run', runId: original.targetExecutionRunId } as const } : {}),
            ...(returnExecutionRunId ? { returnRecipient: { kind: 'execution_run', runId: returnExecutionRunId } as const } : {}),
            ...(original.sidechainId ? { sidechainId: original.sidechainId } : {}) };
    };
    const results = [];
    for (const key of params.requests) results.push({ sessionId: key.sessionId, localId: key.localId, reply: await read(key) });
    return results;
}

/** Original-requester observation or non-publishing person review, never a raw metadata actor. */
export async function mutateSessionMessageReplyForAccountInTx(tx: Tx, params: Readonly<{
    accountId: string; sessionId: string; localId: string; authentication: SessionAccessAuthentication;
}> & SessionMessageReplyAccountMutationV1): Promise<SessionMessageReplyMutationResultV1> {
    const personDecision = params.kind === 'discussion_review'
        || params.kind === 'discussion_publication' && params.approvalArtifactId !== undefined;
    if (personDecision && (params.authentication.authority !== 'present_user'
        || params.authentication.sessionRuntimePrincipal || params.authentication.apiTokenGrant
        || params.authentication.externalActionExecutionAuthorized && !params.authentication.approvalDecisionAdmission)) {
        return { v: 1, ok: false, error: 'forbidden' };
    }
    // Publication failure (or clearing one on decline) also invalidates the
    // Discussion's readers, who need not have access to the participant Session.
    const discussionAccountIds = params.kind === 'discussion_review' || params.kind === 'discussion_publication'
        ? await resolveDiscussionAudienceInTx(tx, params.discussionId) : [];
    await acquireSessionAccountCursorLocksInTx(tx, [params.sessionId], discussionAccountIds);
    if (!await canRead(tx, params.accountId, params.sessionId, params.authentication)) return { v: 1, ok: false, error: 'unavailable' };
    const original = await readOriginal(tx, params.sessionId, params.localId);
    if (!original?.progress) return { v: 1, ok: false, error: 'unavailable' };
    const decisionAdmission = params.authentication.approvalDecisionAdmission;
    if (decisionAdmission && personDecision) {
        const current = original.progress;
        // The demanded Session/localId selects canonical pending custody (or
        // its materialized row). Only that row's pending Artifact may advance.
        if (current.returnPublication?.kind === 'approval_pending') {
            if (current.returnPublication.artifactId !== decisionAdmission.artifactId) return { v: 1, ok: false, error: 'forbidden' };
        } else {
            // A response-lost repeat can observe the same terminal state; it
            // cannot replace a failure or advance unrelated settled custody.
            const unchanged = params.kind === 'discussion_review'
                ? current.disposition === 'released' && current.outcome?.kind === 'declined'
                : params.kind === 'discussion_publication' && isDeepStrictEqual(current.returnPublication, params.publication);
            if (!unchanged) return { v: 1, ok: false, error: 'forbidden' };
        }
    }
    if (params.kind === 'discussion_publication') {
        const session = await tx.session.findUnique({ where: { id: params.sessionId }, select: { accountId: true } });
        if (session?.accountId !== params.accountId || (await resolveSessionAccessForOperation(tx, {
            accountId: params.accountId, sessionId: params.sessionId, authentication: params.authentication,
            capability: 'submitAgentInput' })).status !== 'allowed') return { v: 1, ok: false, error: 'forbidden' };
        const current = original.progress;
        const workflowReturn = current.mode === 'wait' && current.workflow !== undefined;
        if ((!workflowReturn && current.mode !== 'return') || !current.outcome || current.outcome.kind === 'declined'
            || current.discussion?.discussionId !== params.discussionId || current.discussion.messageId !== params.messageId
            || current.discussion.participantSessionId !== params.sessionId || current.acceptedTurnId !== params.acceptedTurnId) {
            return { v: 1, ok: false, error: 'conflict' };
        }
        // The append may have committed before its acknowledgement was lost.
        // Rejoin only after current owner admission and the exact original tuple.
        if (current.disposition === 'returned') return { v: 1, ok: true, progress: current };
        if (current.outcome.kind === 'answer' && 'publicationRef' in current.outcome) return { v: 1, ok: false, error: 'conflict' };
        if (params.approvalArtifactId && current.returnPublication?.kind === 'approval_pending'
            && current.returnPublication.artifactId !== params.approvalArtifactId) return { v: 1, ok: false, error: 'conflict' };
        if (current.returnPublication && isDeepStrictEqual(current.returnPublication, params.publication)) return { v: 1, ok: true, progress: current };
        if (!(workflowReturn ? ['observing', 'inline'] : ['return_pending']).includes(current.disposition)
            || current.returnPublication?.kind === 'approval_pending' && !params.approvalArtifactId) return { v: 1, ok: false, error: 'conflict' };
        const progress: SessionMessageReplyProgressV1 = { ...current, returnPublication: params.publication,
            disposition: params.publication.kind === 'failed' && !params.publication.failure.retryable ? 'released' : current.disposition };
        return { v: 1, ok: true, progress: await writeOriginal(tx, original, progress) };
    }
    if (params.kind === 'discussion_review') {
        const session = await tx.session.findUnique({ where: { id: params.sessionId }, select: { accountId: true } });
        if (session?.accountId !== params.accountId || (await resolveSessionAccessForOperation(tx, {
            accountId: params.accountId, sessionId: params.sessionId, authentication: params.authentication,
            capability: 'submitAgentInput' })).status !== 'allowed') return { v: 1, ok: false, error: 'forbidden' };
        const current = original.progress;
        const workflowDraft = current.mode === 'wait' && current.workflow !== undefined;
        if ((!workflowDraft && current.mode !== 'return') || current.discussion?.discussionId !== params.discussionId
            || current.discussion.messageId !== params.messageId || current.discussion.participantSessionId !== params.sessionId
            || current.acceptedTurnId !== params.acceptedTurnId) return { v: 1, ok: false, error: 'conflict' };
        if (current.disposition === 'released' && current.outcome?.kind === 'declined') return { v: 1, ok: true, progress: current };
        if (!(workflowDraft ? ['observing', 'inline'] : ['return_pending']).includes(current.disposition) || current.outcome?.kind === 'declined'
            || current.outcome?.kind === 'answer' && (!('result' in current.outcome)
                || current.outcome.result.sessionId !== params.sessionId)) return { v: 1, ok: false, error: 'conflict' };
        // Rejection discloses no source/body and needs no source-key admission.
        // The private Artifact retains reject versus cancel; C2 only closes the return.
        const { returnPublication: _publication, ...captured } = current;
        const progress: SessionMessageReplyProgressV1 = { ...captured, disposition: 'released', outcome: { kind: 'declined' } };
        return { v: 1, ok: true, progress: await writeOriginal(tx, original, progress) };
    }
    if (readAdmittedAccountAgentReturnSource(original.progress, original.requesterAccountId)) {
        const source = readRequesterAgentReturnSource(original, params.accountId, params.authentication);
        if (params.kind !== 'release' || !source || source.sourceSessionId !== params.authentication.contentDisclosureSessionId) {
            return { v: 1, ok: false, error: 'forbidden' };
        }
        const current = original.progress;
        return { v: 1, ok: true, progress: await writeOriginal(tx, original,
            current.disposition === 'observing' ? { ...current, disposition: 'return_pending' } : current) };
    }
    if (original.progress.sourceSession || original.progress.discussion) return { v: 1, ok: false, error: 'forbidden' };
    if (!await isSessionInputReplySourceCurrentInTx(tx, params.accountId, original.progress, params.authentication,
        { requesterAccountId: original.requesterAccountId, sessionId: original.sessionId })) return { v: 1, ok: false, error: 'unavailable' };
    const row = original.pendingId ? await tx.sessionPendingMessage.findUnique({ where: { id: original.pendingId }, select: { inputAdmissionReceipt: true } })
        : await tx.sessionMessage.findUnique({ where: { id: original.messageId }, select: { inputAdmissionReceipt: true } });
    const receipt = readStoredSessionInputAdmissionReceipt(row?.inputAdmissionReceipt);
    const accountRequester = receipt?.issuer === 'authenticatedAccount' && receipt.actorAccountId === params.accountId;
    const machineRequester = receipt?.issuer === 'authenticatedMachine'
        && !original.progress.humanOrigin
        && receipt.admittedTarget?.accountId === params.accountId
        && await tx.session.findFirst({ where: { id: params.sessionId, accountId: params.accountId }, select: { id: true } }) !== null;
    if (!accountRequester && !machineRequester) {
        return { v: 1, ok: false, error: 'forbidden' };
    }
    const current = original.progress;
    if (params.kind === 'inline' && (!current.outcome || !['observing', 'inline'].includes(current.disposition))) return { v: 1, ok: false, error: 'conflict' };
    const progress: SessionMessageReplyProgressV1 = params.kind === 'inline' ? { ...current, disposition: 'inline' }
        : current.disposition === 'observing' ? { ...current, disposition: 'released' } : current;
    return { v: 1, ok: true, progress: await writeOriginal(tx, original, progress) };
}

async function isCommittedResultInTx(tx: Tx, original: Original, turnId: string, messageId: string,
    status: 'completed' | 'cancelled' = 'completed',
    nativeResult?: Extract<SessionMessageReplyOperationV1, { kind: 'fulfill' }>['nativeResult']): Promise<boolean> {
    if (nativeResult && (!original.targetExecutionRunId || !original.sidechainId || original.messageSeq === undefined
        || original.targetExecutionRunId !== nativeResult.runId || original.sidechainId !== nativeResult.sidechainId)) return false;
    const publication = await loadSessionTranscriptPublication(tx, original.sessionId);
    const result = await tx.sessionMessage.findFirst({ where: buildSessionMessagePublicationWhere({
        where: { id: messageId, sessionId: original.sessionId, sidechainId: original.sidechainId, messageRole: { in: ['agent', 'assistant'] } }, publication,
    }), select: { localId: true, seq: true } });
    if (!result) return false;
    // The current host owns native turn evidence. Its exact committed-row
    // witness is admitted only for this original's accepted Run/sidechain;
    // neither encrypted metadata nor a later row in the parent proves it.
    if (nativeResult) return result.localId === nativeResult.localId && result.seq > original.messageSeq!;
    if (result.localId === deriveSessionMessageReplyAnswerLocalIdV1({ sessionId: original.sessionId, localId: original.localId, acceptedTurnId: turnId })) return true;
    // Only the ordinary terminal owner can prove a primary final. A Run's
    // encrypted native marker is not readable server evidence for an unrelated row.
    if (original.targetExecutionRunId !== null || original.sidechainId !== null || original.messageSeq === undefined) return false;
    const turn = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId: original.sessionId, turnId } },
        select: { status: true, transcriptAnchorsJson: true } });
    const anchors = turn ? parseStoredSessionTurnTranscriptAnchors(turn.transcriptAnchorsJson) : null;
    return turn?.status === status && anchors?.finalAssistantMessageSeq === result.seq
        && anchors.userMessageSeqs?.includes(original.messageSeq) === true;
}

async function acknowledgeReturnedInputInTx(tx: Tx, original: Original, returnedInputLocalId: string): Promise<SessionMessageReplyMutationResultV1> {
    const current = original.progress;
    const destinationSessionId = current?.humanOrigin?.sessionId ?? current?.sourceSession?.sourceSessionId;
    if (!destinationSessionId || current?.discussion || !current?.outcome || !['return_pending', 'returned'].includes(current.disposition)
        || !current.acceptedTurnId && !isSessionReplyOutcomeWithoutTurn(current.outcome)) return { v: 1, ok: false, error: 'conflict' };
    if (returnedInputLocalId !== deriveSessionMessageReplyReturnLocalIdV1({ sessionId: original.sessionId,
        localId: original.localId, acceptedTurnId: current.acceptedTurnId })
        || current.returnedInputLocalId && current.returnedInputLocalId !== returnedInputLocalId) return { v: 1, ok: false, error: 'conflict' };
    // An ACK alone is not delivery evidence. Rejoin the actual admitted original destination.
    const returned = await tx.sessionPendingMessage.findUnique({ where: { sessionId_localId: {
        sessionId: destinationSessionId, localId: returnedInputLocalId,
    } }, select: { inputAdmissionReceipt: true, targetExecutionRunId: true } }) ?? await tx.sessionMessage.findUnique({ where: { sessionId_localId: {
        sessionId: destinationSessionId, localId: returnedInputLocalId,
    } }, select: { inputAdmissionReceipt: true, targetExecutionRunId: true } });
    const receipt = readStoredSessionInputAdmissionReceipt(returned?.inputAdmissionReceipt);
    if (receipt?.issuer !== 'authenticatedMachine'
        || returned?.targetExecutionRunId !== await resolveReturnExecutionRunIdInTx(tx, current)) return { v: 1, ok: false, error: 'conflict' };
    const progress: SessionMessageReplyProgressV1 = { ...current, disposition: 'returned', returnedInputLocalId };
    return { v: 1, ok: true, progress: await writeOriginal(tx, original, progress) };
}

export async function mutateSessionMessageReplyForMachineInTx(tx: Tx, params: Readonly<{
    accountId: string; installationId: string; mutation: SessionMessageReplyMachineMutationV1; authentication: SessionAccessAuthentication;
}>): Promise<SessionMessageReplyMutationResultV1> {
    const { mutation } = params;
    await acquireSessionAccountCursorLocksInTx(tx, [mutation.requestSessionId]);
    if (!await isSessionMessageReplyMachineCurrentInTx(tx, { ...params, machineId: mutation.machineId })) return { v: 1, ok: false, error: 'forbidden' };
    const original = await readOriginal(tx, mutation.requestSessionId, mutation.requestLocalId);
    if (!original || !await canRecoverOriginalReplyInTx(tx, original, { ...params, machineId: mutation.machineId })) {
        return { v: 1, ok: false, error: 'forbidden' };
    }
    const requestKey = { sessionId: mutation.requestSessionId, localId: mutation.requestLocalId };
    const visible = (await readSessionMessageRepliesInTx(tx, {
        ...params,
        requests: [requestKey],
        preloadedOriginals: new Map([[replyKey(requestKey), original]]),
    }))[0]!.reply;
    if (visible.status !== 'available') return { v: 1, ok: false, error: 'unavailable' };
    return acknowledgeReturnedInputInTx(tx, original, mutation.operation.returnedInputLocalId);
}

/** Every mutation is authenticated as the current publisher of its actual role. */
export async function mutateSessionMessageReplyInTx(tx: Tx, params: Readonly<{
    accountId: string; mutation: SessionMessageReplyMutationV1; publisherAuthority: CurrentSessionPublisherAuthority;
    authentication: SessionAccessAuthentication;
}>): Promise<SessionMessageReplyMutationResultV1> {
    const { mutation } = params;
    await acquireSessionAccountCursorLocksInTx(tx, [mutation.sessionId, mutation.requestSessionId]);
    if (!await hasExactCurrentPublisherAuthorityInTx(tx, params.publisherAuthority, params.accountId, mutation.sessionId,
        undefined, { admittedWork: true })) {
        return { v: 1, ok: false, error: 'forbidden' };
    }
    const requestKey = { sessionId: mutation.requestSessionId, localId: mutation.requestLocalId };
    const original = await readOriginal(tx, mutation.requestSessionId, mutation.requestLocalId);
    if (!original?.progress) return { v: 1, ok: false, error: 'unavailable' };
    const agentReturn = readAdmittedAccountAgentReturnSource(original.progress, original.requesterAccountId);
    if (agentReturn) {
        if (mutation.sessionId !== mutation.requestSessionId || mutation.operation.kind !== 'fulfill') {
            return { v: 1, ok: false, error: 'unavailable' };
        }
    } else {
        const visible = (await readSessionMessageRepliesInTx(tx, {
            accountId: params.accountId,
            requests: [requestKey],
            authentication: params.authentication,
            preloadedOriginals: new Map([[replyKey(requestKey), original]]),
        }))[0]!.reply;
        if (visible.status !== 'available') return { v: 1, ok: false, error: 'unavailable' };
    }
    const current = original.progress;
    const { operation } = mutation;
    const sourceActor = mutation.sessionId === current.sourceSession?.sourceSessionId;
    let progress = current;
    if (operation.kind === 'fulfill') {
        if (operation.outcome.kind === 'declined') return { v: 1, ok: false, error: 'forbidden' };
        if (mutation.sessionId !== mutation.requestSessionId) return { v: 1, ok: false, error: 'forbidden' };
        if (current.acceptedTurnId !== operation.turnId) return { v: 1, ok: false, error: 'conflict' };
        const outcome = operation.outcome;
        if ('result' in outcome) {
            if (outcome.result.sessionId !== mutation.requestSessionId
                || original.targetExecutionRunId !== null && original.sidechainId === null
                || !await isCommittedResultInTx(tx, original, operation.turnId, outcome.result.messageId,
                    outcome.kind === 'cancelled' ? 'cancelled' : 'completed', operation.nativeResult)) return { v: 1, ok: false, error: 'conflict' };
        } else if (outcome.kind === 'answer') {
            // Native resource publications are fulfilled in their own committed transaction,
            // where that owner proves actor, addressing and access before calling the hook.
            return { v: 1, ok: false, error: 'forbidden' };
        }
        if (current.outcome && !isDeepStrictEqual(current.outcome, outcome)) return { v: 1, ok: false, error: 'conflict' };
        progress = await releaseDiscussionWatchReturnInTx(tx, { ...current, outcome });
    } else {
        if (!sourceActor && !(operation.kind === 'returned' && mutation.sessionId === mutation.requestSessionId)) {
            return { v: 1, ok: false, error: 'forbidden' };
        }
        if (operation.kind === 'inline') {
            if (!current.outcome || !['observing', 'inline'].includes(current.disposition)) return { v: 1, ok: false, error: 'conflict' };
            progress = { ...current, disposition: 'inline' };
        } else if (operation.kind === 'release') {
            if (current.disposition === 'observing') progress = { ...current, disposition: current.mode === 'return' ? 'return_pending' : 'released' };
        } else {
            return acknowledgeReturnedInputInTx(tx, original, operation.returnedInputLocalId);
        }
    }
    const written = await writeOriginal(tx, original, progress);
    return { v: 1, ok: true, progress: agentReturn ? projectAgentReturnForAnsweringSession(written) : written };
}

/** Resource owners call this only after a successful named publication in the same transaction. */
export async function fulfillSessionInputReplyPublicationInTx(tx: Tx, params: Readonly<{
    accountId: string; sessionId: string; localId: string; acceptedTurnId: string;
    outcome: SessionMessageReplyOutcomeV1;
}>): Promise<boolean> {
    const original = await readOriginal(tx, params.sessionId, params.localId);
    if (!original?.progress || original.progress.acceptedTurnId !== params.acceptedTurnId
        || !await isSessionInputReplySourceCurrentInTx(tx, params.accountId, original.progress, undefined,
            { requesterAccountId: original.requesterAccountId, sessionId: original.sessionId })) return false;
    if (original.progress.outcome) return isDeepStrictEqual(original.progress.outcome, params.outcome);
    await writeOriginal(tx, original, { ...original.progress, outcome: params.outcome });
    return true;
}

/** An informational Canvas input can run without acquiring answer custody. */
function settleDiscussionWatchProgress(progress: SessionMessageReplyProgressV1, answerPolicy?: string): SessionMessageReplyProgressV1 {
    if (!progress.discussion) return progress;
    const informational = progress.mode === 'return' && progress.disposition === 'observing';
    const ordinaryWatch = progress.disposition === 'return_pending' && answerPolicy === 'watches_and_speaks_up';
    return informational || ordinaryWatch ? { ...progress, disposition: 'released' } : progress;
}

/** Watch consideration settles privately; an explicit committed reply is already `returned`. */
async function releaseDiscussionWatchReturnInTx(tx: Tx, progress: SessionMessageReplyProgressV1): Promise<SessionMessageReplyProgressV1> {
    if (!progress.discussion || progress.disposition !== 'return_pending') return settleDiscussionWatchProgress(progress);
    const participant = await tx.discussionParticipant.findUnique({ where: { discussionId_sessionId: {
        discussionId: progress.discussion.discussionId, sessionId: progress.discussion.participantSessionId } }, select: { answerPolicy: true } });
    return settleDiscussionWatchProgress(progress, participant?.answerPolicy);
}

function sessionTurnUserMessagesWhere(sessionId: string, turnId: string, anchoredInputs: readonly number[],
    includeAccepted: boolean): Prisma.SessionMessageWhereInput {
    return { sessionId, messageRole: 'user', targetExecutionRunId: null, sidechainId: null,
        OR: [
            ...(anchoredInputs.length > 0 ? [{ seq: { in: [...anchoredInputs] } }] : []),
            ...(includeAccepted ? [{ acceptedTurnId: turnId, OR: [
                { turnStartWitnessId: turnId },
                { acceptedTurnKind: 'steer', turnStartWitnessId: null },
            ] }] : []),
        ],
    };
}

async function hasOnlyOriginalTurnInputInTx(tx: Tx, original: Original, turnId: string): Promise<boolean> {
    if (!original.messageId || original.targetExecutionRunId !== null || original.sidechainId !== null) return false;
    const turn = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: { sessionId: original.sessionId, turnId } },
        select: { status: true, transcriptAnchorsJson: true } });
    if (turn?.status !== 'completed') return false;
    const anchors = parseStoredSessionTurnTranscriptAnchors(turn.transcriptAnchorsJson);
    const inputs = await tx.sessionMessage.findMany({
        // Two rows disprove a single input, including a steer committed after settlement.
        where: sessionTurnUserMessagesWhere(original.sessionId, turnId, anchors?.userMessageSeqs ?? [], true),
        select: { id: true }, take: 2,
    });
    return inputs.length === 1 && inputs[0]?.id === original.messageId;
}

/** Runs inside the canonical turn transaction: exact inputs, exact final, no latest-text inference. */
export async function projectSessionInputRepliesFromTurnInTx(tx: Tx, turn: Readonly<{
    sessionId: string; turnId: string; status: string; transcriptAnchorsJson: string | null; lastRuntimeIssueJson: string | null;
}>, lateAcceptedLocalId?: string, stoppedByPerson?: true): Promise<void> {
    const terminal = ['completed', 'failed', 'cancelled'].includes(turn.status);
    if (!terminal && lateAcceptedLocalId !== undefined) return;
    const anchors = parseStoredSessionTurnTranscriptAnchors(turn.transcriptAnchorsJson);
    const sourceTurns = new Map<string, readonly number[]>([[turn.turnId, anchors?.userMessageSeqs ?? []]]);
    // Only the final turn settles the reply. A waiting continuation carries the link forward.
    if (terminal) await addWaitingSessionTurnAncestorsInTx(tx, turn.sessionId, anchors?.continuesTurnId, sourceTurns);

    const inputSources = new Map<string, Set<string>>();
    const rememberInput = (localId: string, turnId: string) => {
        const sources = inputSources.get(localId);
        if (sources) sources.add(turnId);
        else inputSources.set(localId, new Set([turnId]));
    };
    for (const [sourceTurnId, anchoredInputs] of sourceTurns) {
        if (!terminal && anchoredInputs.length === 0) continue;
        // An unanchored starter uses the accepted Turn and start witness. A steer
        // can commit after the final answer and uses its incumbent Turn's accepted ID.
        const inputs = await tx.sessionMessage.findMany({
            where: { ...sessionTurnUserMessagesWhere(turn.sessionId, sourceTurnId, anchoredInputs, terminal),
                replyDisposition: { not: null }, ...(lateAcceptedLocalId === undefined ? {} : { localId: lateAcceptedLocalId }) },
            select: { localId: true },
        });
        for (const input of inputs) if (input.localId) rememberInput(input.localId, sourceTurnId);
    }
    const final = inputSources.size > 0 && terminal && typeof anchors?.finalAssistantMessageSeq === 'number'
        ? await tx.sessionMessage.findFirst({ where: { sessionId: turn.sessionId, seq: anchors.finalAssistantMessageSeq,
            sidechainId: null, messageRole: { in: ['agent', 'assistant'] } }, select: { id: true } }) : null;
    // An accepted input without a message row keeps its custody on its Pending entry.
    if (terminal) {
        const retained = await tx.sessionPendingMessage.findMany({
            where: { sessionId: turn.sessionId, messageRole: 'user', targetExecutionRunId: null, replyDisposition: { in: ['observing', 'return_pending'] },
                ...(lateAcceptedLocalId === undefined ? { status: 'discarded', discardedReason: 'provider_accepted' } : { localId: lateAcceptedLocalId }) },
            select: { localId: true, replyProgress: true },
        });
        for (const entry of retained) {
            const acceptedTurnId = parseProgress(entry.replyProgress)?.acceptedTurnId;
            if (acceptedTurnId && sourceTurns.has(acceptedTurnId)) rememberInput(entry.localId, acceptedTurnId);
        }
    }
    const inputKeys = [...inputSources.keys()].map(localId => ({ sessionId: turn.sessionId, localId }));
    const originals = inputKeys.length > 0 ? await readOriginals(tx, inputKeys) : new Map<string, Original>();
    const eligible: { original: Original; progress: SessionMessageReplyProgressV1 }[] = [];
    for (const original of originals.values()) {
        const progress = original.progress;
        if (!progress) continue;
        const sources = inputSources.get(original.localId);
        const acceptsHere = sources?.has(turn.turnId) && (!progress.acceptedTurnId || progress.acceptedTurnId === turn.turnId);
        const followsWaitingTurn = !progress.outcome && progress.acceptedTurnId !== undefined
            && sources?.has(progress.acceptedTurnId);
        // An exact partial can arrive after this continuation cancelled.
        const enrichesCancellation = progress.acceptedTurnId === turn.turnId && turn.status === 'cancelled'
            && final !== null && progress.outcome?.kind === 'cancelled' && !('result' in progress.outcome)
            && progress.disposition !== 'returned';
        if (acceptsHere || followsWaitingTurn || enrichesCancellation) eligible.push({ original, progress });
    }
    const watchParticipantPolicies = new Map<string, string>();
    if (terminal && eligible.length > 0) {
        const watchTargets = [...new Map(
            eligible.flatMap(({ progress }) => {
                if (!progress.discussion || progress.disposition !== 'return_pending') return [];
                const target = { discussionId: progress.discussion.discussionId, sessionId: progress.discussion.participantSessionId };
                return [[JSON.stringify([target.discussionId, target.sessionId]), target] as const];
            }),
        ).values()];
        for (const chunk of portableQueryChunks({ values: watchTargets, bindingsPerValue: 2, fixedBindings: 1 })) {
            const participants = await tx.discussionParticipant.findMany({
                where: {
                    discussionId: { in: [...new Set(chunk.map(item => item.discussionId))] },
                    sessionId: { in: [...new Set(chunk.map(item => item.sessionId))] },
                },
                select: { discussionId: true, sessionId: true, answerPolicy: true },
            });
            for (const participant of participants) {
                if (participant.sessionId !== null) {
                    watchParticipantPolicies.set(JSON.stringify([participant.discussionId, participant.sessionId]), participant.answerPolicy);
                }
            }
        }
    }
    // Why the turn failed, in the recovery facts custody may keep; the Agent's own words stay in its transcript.
    const issue = turn.status === 'failed' ? parseStoredSessionRuntimeIssue(turn.lastRuntimeIssueJson) : null;
    for (const { original, progress: prior } of eligible) {
        let progress: SessionMessageReplyProgressV1 = { ...prior, acceptedTurnId: turn.turnId };
        // Cancellation can precede durable partial-answer custody. Enrich the
        // same unreturned outcome when its exact anchor arrives; never replay
        // a returned reply or replace an explicit answer/pass.
        const receivesCancelledPartial = turn.status === 'cancelled' && final
            && progress.outcome?.kind === 'cancelled' && !('result' in progress.outcome)
            && progress.disposition !== 'returned';
        if (terminal && (!progress.outcome || receivesCancelledPartial)) {
            progress = { ...progress, outcome: turn.status === 'failed'
                ? { kind: 'failed', ...(issue ? { runtimeIssueV1: projectSessionRuntimeIssueMetadataV1(issue) } : {}) }
                : turn.status === 'cancelled' ? { kind: 'cancelled',
                    ...(prior.workflow && (stoppedByPerson || (prior.outcome?.kind === 'cancelled' && prior.outcome.stoppedByPerson))
                        ? { stoppedByPerson: true as const } : {}),
                    ...(final ? { result: { sessionId: turn.sessionId, messageId: final.id } } : {}) }
                : final ? { kind: 'answer', result: { sessionId: turn.sessionId, messageId: final.id } } : { kind: 'terminal_no_result' } };
        }
        if (terminal && progress.discussion) {
            const policy = progress.disposition === 'return_pending'
                ? watchParticipantPolicies.get(JSON.stringify([progress.discussion.discussionId, progress.discussion.participantSessionId]))
                : undefined;
            progress = settleDiscussionWatchProgress(progress, policy);
        }
        await writeOriginal(tx, original, progress);
    }
    if (terminal && lateAcceptedLocalId === undefined) {
        for (const sourceTurnId of sourceTurns.keys()) {
            await releaseSessionInputReplyObserversForSourceInTx(tx, turn.sessionId, sourceTurnId);
        }
    }
}

export async function addWaitingSessionTurnAncestorsInTx(
    tx: Tx, sessionId: string, previousTurnId: string | undefined, waitingTurns: Map<string, readonly number[]>,
): Promise<void> {
    while (previousTurnId !== undefined && !waitingTurns.has(previousTurnId)) {
        const previous = await tx.sessionTurn.findUnique({
            where: { sessionId_turnId: { sessionId, turnId: previousTurnId } },
            select: { status: true, transcriptAnchorsJson: true },
        });
        if (previous?.status !== 'waiting') break;
        const anchors = parseStoredSessionTurnTranscriptAnchors(previous.transcriptAnchorsJson);
        waitingTurns.set(previousTurnId, anchors?.userMessageSeqs ?? []);
        previousTurnId = anchors?.continuesTurnId;
    }
}

async function releaseSessionInputReplyObserversForSourceInTx(tx: Tx, sessionId: string, turnId: string): Promise<void> {
    const where = { replySourceSessionId: sessionId, replySourceTurnId: turnId, replyDisposition: 'observing' };
    const pending = await tx.sessionPendingMessage.findMany({ where, select: { sessionId: true, localId: true } });
    const messages = await tx.sessionMessage.findMany({ where, select: { sessionId: true, localId: true } });
    const keys: ReplyKey[] = [];
    const visited = new Set<string>();
    for (const input of [...pending, ...messages]) {
        if (!input.localId) continue;
        const identity = { sessionId: input.sessionId, localId: input.localId };
        const key = replyKey(identity);
        if (visited.has(key)) continue;
        visited.add(key);
        keys.push(identity);
    }
    if (keys.length === 0) return;
    const originals = await readOriginals(tx, keys);
    for (const identity of keys) {
        const original = originals.get(replyKey(identity));
        if (original?.progress?.disposition === 'observing') await writeOriginal(tx, original, { ...original.progress,
            disposition: original.progress.mode === 'return' ? 'return_pending' : 'released' });
    }
}

/** The native Run lifecycle supplies its actual accepted source input, not a fabricated primary turn. */
export async function releaseSessionMessageReplySourceTurnInTx(tx: Tx, params: Readonly<{
    accountId: string; request: SessionMessageReplySourceTurnReleaseV1; publisherAuthority: CurrentSessionPublisherAuthority;
}>): Promise<SessionMessageReplySourceTurnReleaseResultV1> {
    const { request } = params;
    await acquireSessionAccountCursorLocksInTx(tx, [request.sessionId]);
    if (!await hasExactCurrentPublisherAuthorityInTx(tx, params.publisherAuthority, params.accountId, request.sessionId,
        undefined, { admittedWork: true })) return { v: 1, ok: false, error: 'forbidden' };
    const input = await tx.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId: request.sessionId, localId: request.sourceInputId } },
        select: { targetExecutionRunId: true, acceptedTurnId: true, session: { select: { accountId: true, archivedAt: true, account: { select: { status: true } } } } } });
    if (!input?.targetExecutionRunId || input.acceptedTurnId !== request.sourceTurnId || input.session.accountId !== params.accountId
        || input.session.archivedAt !== null || input.session.account.status !== 'active') return { v: 1, ok: false, error: 'unavailable' };
    await releaseSessionInputReplyObserversForSourceInTx(tx, request.sessionId, request.sourceTurnId);
    return { v: 1, ok: true };
}

/** Pre-provider cancellation/rejection stays on the original admitted row without inventing a turn. */
export async function settleUnacceptedSessionInputReplyInTx(tx: Tx, sessionId: string, localId: string, kind: 'cancelled' | 'failed' | 'terminal_no_result', runtimeIssueV1?: SessionRuntimeIssueV1): Promise<void> {
    const original = await readOriginal(tx, sessionId, localId);
    if (!original?.progress || original.progress.acceptedTurnId || original.progress.outcome) return;
    await writeOriginal(tx, original, settleDiscussionWatchProgress({ ...original.progress, outcome: kind === 'failed' && runtimeIssueV1
        ? { kind, runtimeIssueV1: projectSessionRuntimeIssueMetadataV1(runtimeIssueV1) } : sessionMessageReplyEnd(kind) }));
}

/** Only the refusal that closed this original reply may be reopened with its Pending release. */
export async function reopenUnacceptedSessionInputReplyAfterRefusalInTx(
    tx: Tx, sessionId: string, localId: string, refusal: SessionRuntimeIssueV1, options?: Readonly<{ exact: true }>,
): Promise<void> {
    const original = await readOriginal(tx, sessionId, localId);
    if (!original?.progress) return;
    const { progress } = original;
    if (progress.acceptedTurnId || progress.outcome?.kind !== 'failed'
        || progress.disposition === 'inline' || progress.disposition === 'returned') return;
    const displayedRefusal = progress.outcome.runtimeIssueV1;
    // Pending can refine a rejected send to reconnect-required while the author
    // still sees the first refusal. Both refer to the same unaccepted input.
    const refinedCredentialRefusal = !options?.exact && refusal.code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired
        && displayedRefusal?.occurredAt === refusal.occurredAt
        && isSessionCredentialRefusal(displayedRefusal);
    if (!refinedCredentialRefusal && !isDeepStrictEqual(displayedRefusal, projectSessionRuntimeIssueMetadataV1(refusal))) return;
    const { outcome: _refusal, ...reopened } = progress;
    await writeOriginal(tx, original, reopened);
}
