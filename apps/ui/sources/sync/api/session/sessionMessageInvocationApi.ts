import { isRecord } from '@happier-dev/protocol/common/records';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionQuestionCorrectionInputV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import {
    isPendingDeliveryArchivedUncertaintyReasonV1, isPendingDeliveryProviderEffectPossibleV1,
    normalizePendingDeliveryStatusV1, parsePendingDeliveryStatusV1, type PendingDeliveryStatusV1,
} from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY, HomePictureUploadIdsV1Schema } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { readSessionMessageByLocalId } from './readSessionMessageByLocalId';
import { pendingQueuePath } from './pendingQueuePath';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { readParticipantRecipientRoutingIdentityV1, type ParticipantExecutionRunRecipientRoutingIdentityV1,
    type ParticipantRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { persistSessionTranscriptMessage } from '@happier-dev/session-core/messages';
import type { AgentEvent } from '@happier-dev/session-core/raw';
import { SessionMessageInvocationV1Schema, deriveSessionMessageInvocationLocalIdV1,
    readSessionMessageInvocationV1, type SessionMessageInvocationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { readStoredSessionMessage } from '@/sync/runtime/readStoredSessionContent';
import type { ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { ServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import type { Encryption } from '@/sync/encryption/encryption';
import { SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { normalizeSessionTargetV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

const sessionMessageAnswer = answerReader(SessionMessageV1Schema);

type SourceTranscriptScope = Readonly<{ scope: ServerAccountScope; sessionId: string; isCurrent: () => boolean; signal?: AbortSignal }>;
type SourceTranscriptContext = Readonly<{
    authority: ServerAccountRequestAuthority; guard: ServerAccountScopeRequestGuard;
    session: Awaited<ReturnType<typeof readSessionSnapshotForAuthority>>['session'];
    mode: 'plain' | 'e2ee'; encryption: ReturnType<Encryption['getSessionEncryption']>;
}>;
export async function withSourceTranscript<TResult>(input: SourceTranscriptScope, operation: (context: SourceTranscriptContext) => Promise<TResult>, passive = false): Promise<TResult> {
    return runWithServerAccountScopeRequestGuard({ ...input, staleError: () => new Error('Composer submission retired') }, async guard =>
        runWithServerRequestAuthorityForServerAccountScope({ scope: input.scope,
            activeRequest: async () => { throw new Error('Source transcript requires captured Account authority'); },
        }, async authority => {
            guard.check();
            const { session } = await readSessionSnapshotForAuthority({ authority, sessionId: input.sessionId,
                includeTurns: false, signal: guard.signal, isCurrent: guard.isCurrent,
                ...(passive ? { includeMetadataTupleMutationSnapshot: false, claimUnopenedStepSession: false } : {}) });
            guard.check();
            const encryption = authority.context.encryption?.getSessionEncryption(input.sessionId) ?? null;
            if (session.encryptionMode !== 'plain' && !encryption) throw new Error('Source transcript key unavailable');
            return operation({ authority, guard, session, encryption, mode: session.encryptionMode === 'plain' ? 'plain' : 'e2ee' });
        }));
}

export async function readSourceRow(context: SourceTranscriptContext, sessionId: string, localId: string, includeRetainedInput = false) {
    const { authority, guard, mode, encryption } = context;
    const response = await readSessionMessageByLocalId(authority.request, sessionId, localId, guard.signal, includeRetainedInput);
    guard.check();
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('Source invocation unavailable');
    const payload: unknown = await response.json();
    const wire = payload && typeof payload === 'object' && 'message' in payload ? payload.message : undefined;
    const row = sessionMessageAnswer.safeParse(wire);
    if (!row.success || row.data.localId !== localId) throw new Error('Source invocation identity unavailable');
    const opened = await readStoredSessionMessage({ message: row.data, sessionEncryptionMode: mode,
        ...(encryption ? { decryptMessage: (message: typeof row.data) => encryption.decryptMessage(message) } : {}) });
    guard.check();
    return { raw: opened?.content, receipt: row.data.inputAdmissionReceipt, messageRole: row.data.messageRole,
        message: row.data, acceptedDelivery: opened?.acceptedDelivery, wire };
}

export function readCommittedSessionInputText(input: SourceTranscriptScope & Readonly<{ localId: string }>) {
    return withSourceTranscript(input, async context => {
        const row = await readSourceRow(context, input.sessionId, input.localId);
        if (!row || row.message.pendingOwnsTranscript || row.message.notDelivered) return undefined;
        if (row.raw?.role !== 'user' || row.raw.content.type !== 'text') throw new Error('Committed Session input text unavailable');
        return row.raw.content.text;
    }, true);
}

type AddressedInputReadScope = SourceTranscriptScope & Readonly<{
    recipient?: ParticipantExecutionRunRecipientRoutingIdentityV1;
    localIds: readonly string[];
    matchesPendingId: (localId: string) => boolean;
}>;
type RetainedSessionInput = Readonly<{ localId: string; delivery: PendingDeliveryStatusV1 | null }>;

function projectPendingInputArrival(delivery: PendingDeliveryStatusV1 | null, ownsTranscript: boolean) {
    if (delivery?.status === 'blocked') {
        return isPendingDeliveryProviderEffectPossibleV1(delivery)
            ? { status: 'not_confirmed' as const }
            : { status: 'failed' as const, reason: delivery.runtimeIssueV1?.code ?? delivery.reason };
    }
    if (delivery?.status === 'discarded') {
        return isPendingDeliveryArchivedUncertaintyReasonV1(delivery.reason)
            ? { status: 'not_confirmed' as const }
            : { status: 'failed' as const, reason: delivery.runtimeIssueV1?.code ?? delivery.reason ?? 'not_delivered' };
    }
    return delivery || ownsTranscript ? { status: 'waiting_for_computer' as const } : { status: 'not_confirmed' as const };
}

function readSettledInputDelivery(
    message: Pick<SessionQuestionCorrectionInputV1, 'notDelivered'>,
    acceptedDelivery: unknown,
    witness: unknown,
    issue: SessionRuntimeIssueV1 | undefined,
) {
    if (issue || message.notDelivered) {
        return { status: 'failed' as const, reason: issue?.code ?? message.notDelivered?.reason ?? 'not_delivered' };
    }
    if ((typeof witness === 'string' && witness.length > 0) || acceptedDelivery) return { status: 'arrived' as const };
}

function readSourceRowDelivery({ message, acceptedDelivery, wire }: NonNullable<Awaited<ReturnType<typeof readSourceRow>>>) {
    const issue = wire && typeof wire === 'object' && 'inputDeliveryIssue' in wire
        ? SessionRuntimeIssueV1Schema.safeParse(wire.inputDeliveryIssue).data : undefined;
    const witness = wire && typeof wire === 'object' && 'turnStartWitnessId' in wire ? wire.turnStartWitnessId : undefined;
    return readSettledInputDelivery(message, acceptedDelivery, witness, issue);
}

export type DeliveredQuestionCorrectionInput = Readonly<{ localId: string; meta: unknown; at: number }>;

export async function openDeliveredQuestionCorrectionInputs(
    inputs: readonly SessionQuestionCorrectionInputV1[],
    mode: SourceTranscriptContext['mode'],
    encryption: SourceTranscriptContext['encryption'],
    signal?: AbortSignal,
): Promise<readonly DeliveredQuestionCorrectionInput[]> {
    if (!inputs.length) return [];
    const decrypted = mode === 'e2ee' && encryption
        ? await encryption.decryptMessages([...inputs], { historicalSessionDemand: true, signal }) : [];
    const opened = await Promise.all(inputs.map(async (message, index) => {
        const input = await readStoredSessionMessage({ message, sessionEncryptionMode: mode,
            decryptMessage: async () => decrypted[index] ?? null });
        if (input?.content?.role !== 'user' || input.content.content.type !== 'text'
            || readSettledInputDelivery(message, input.acceptedDelivery, message.turnStartWitnessId, message.inputDeliveryIssue)?.status !== 'arrived') return null;
        return { localId: message.localId, meta: input.content.meta, at: message.createdAt };
    }));
    return opened.filter(row => row !== null);
}

export async function readAddressedSessionInputs(input: AddressedInputReadScope) {
    return withSourceTranscript(input, async context => {
        const { guard, authority } = context;
        const pending = await readRetainedSessionInputRows(authority, guard, input.sessionId, input.recipient);
        const pendingById = new Map(pending.filter(row => input.matchesPendingId(row.localId)).map(row => [row.localId, row.delivery]));
        const ids = new Set([...input.localIds, ...pendingById.keys()]);
        return (await Promise.all([...ids].map(async localId => {
            const row = await readSourceRow(context, input.sessionId, localId, true);
            if (!row) return null;
            const { raw, message } = row;
            if (raw?.role !== 'user' || raw.content.type !== 'text') return null;
            const delivery = readSourceRowDelivery(row)
                ?? projectPendingInputArrival(pendingById.get(localId) ?? null, message.pendingOwnsTranscript === true);
            return { localId, meta: raw.meta, at: message.createdAt, delivery };
        }))).filter(row => row !== null);
    });
}

async function readRetainedSessionInputRows(
    authority: ServerAccountRequestAuthority, guard: ServerAccountScopeRequestGuard, sessionId: string,
    recipient?: ParticipantExecutionRunRecipientRoutingIdentityV1,
    requireConfirmedAbsence = false,
): Promise<readonly RetainedSessionInput[]> {
    const response = await authority.request(
        `${pendingQueuePath(sessionId, recipient)}?includeDiscarded=1`,
        { method: 'GET', signal: guard.signal }, { retry: 'none' });
    guard.check();
    if (response.status === 404 && !requireConfirmedAbsence) return [];
    if (!response.ok) throw new Error('Session Pending input unavailable');
    const payload: unknown = await response.json();
    guard.check();
    const pending = payload && typeof payload === 'object' && 'pending' in payload ? payload.pending : null;
    if (!Array.isArray(pending)) throw new Error('Session Pending input lookup returned an invalid response');
    return pending.flatMap((row: unknown) => {
        if (!isRecord(row) || typeof row.localId !== 'string') {
            if (requireConfirmedAbsence) throw new Error('Session Pending input lookup returned an incomplete response');
            return [];
        }
        if (requireConfirmedAbsence && readPendingLocalId(row.localId) === null) {
            throw new Error('Session Pending input lookup returned an incomplete response');
        }
        const delivery = parsePendingDeliveryStatusV1('deliveryStatus' in row ? row.deliveryStatus : undefined)
            ?? ('status' in row && (row.status === 'queued' || row.status === 'discarded')
                ? normalizePendingDeliveryStatusV1(row) : null);
        return [{ localId: row.localId, delivery }];
    });
}

/** A matching message can already be waiting at Home or be stored under a different envelope. */
export async function readConflictingSessionMessageArrival(
    { message, expectedHomePictureUploadIds, requireDelivered, recipient, ...source }: SourceTranscriptScope & Readonly<{
        localId: string;
        message: string;
        expectedHomePictureUploadIds?: readonly string[];
        requireDelivered?: boolean;
        /** The conversation the message was sent to; null is the main one. Left out, it isn't compared. */
        recipient?: ParticipantRecipientRoutingIdentityV1 | null;
        includeRetainedInput?: boolean;
    }>,
): Promise<'arrived' | 'absent' | 'different'> {
    return withSourceTranscript(source, async context => {
        const includesPictures = expectedHomePictureUploadIds !== undefined;
        const row = await readSourceRow(context, source.sessionId, source.localId, includesPictures || source.includeRetainedInput === true);
        const raw = row?.raw;
        if (!row || raw?.role !== 'user' || raw.content.type !== 'text') return 'absent';
        if (raw.content.text !== message) return 'different';
        if (recipient !== undefined) {
            const stored = readParticipantRecipientRoutingIdentityV1(raw.meta, 'stored');
            if (!sameStrictJsonValue(stored, recipient) || !recipient && row.message.sidechainId) return 'different';
        }
        if (requireDelivered && readSourceRowDelivery(row)?.status !== 'arrived') return 'absent';
        if (!includesPictures) return 'arrived';

        if (context.mode !== 'plain' || row?.messageRole !== 'user'
            || row.receipt?.issuer !== 'authenticatedAccount' || row.receipt.actorAccountId !== source.scope.accountId) {
            return 'different';
        }
        const storedPictures = HomePictureUploadIdsV1Schema.safeParse(raw.meta?.[HOME_PICTURE_UPLOAD_IDS_META_KEY]);
        return storedPictures.success && sameStrictJsonValue(storedPictures.data, expectedHomePictureUploadIds) ? 'arrived' : 'different';
    });
}

/** Whether the Home has a conversation message under this exact id; its content stays unread. */
export async function hasSessionMessageAtHome({
    localId, requireConfirmedAbsence, requireTurnStartWitness, ...input
}: SourceTranscriptScope & Readonly<{
    localId: string; requireConfirmedAbsence?: boolean; requireTurnStartWitness?: true;
}>): Promise<boolean> {
    return runWithServerAccountScopeRequestGuard({ ...input, staleError: () => new Error('Composer submission retired') }, async guard =>
        runWithServerRequestAuthorityForServerAccountScope({ scope: input.scope,
            activeRequest: async () => { throw new Error('Source transcript requires captured Account authority'); },
        }, async authority => {
            // A runner can take the input even when Home retains only its Pending turn witness.
            const response = await readSessionMessageByLocalId(authority.request, input.sessionId, localId, guard.signal,
                requireTurnStartWitness);
            guard.check();
            if (response.ok) {
                if (!requireTurnStartWitness) return true;
                const answer: unknown = await response.json();
                guard.check();
                const row = isRecord(answer) && isRecord(answer.message) ? answer.message : null;
                if (!row || row.localId !== localId) throw new Error('Session message identity unavailable');
                return row.messageRole === 'user' && !row.sidechainId && !row.notDelivered && !row.inputDeliveryIssue
                    && typeof row.turnStartWitnessId === 'string' && row.turnStartWitnessId.length > 0;
            }
            if (response.status === 404) {
                if (!requireConfirmedAbsence) return false;
                const absence: unknown = await response.json().catch(() => undefined);
                guard.check();
                // The Home also conceals inaccessible Sessions with a 404.
                if (isRecord(absence) && absence.error === 'Message not found') return false;
            }
            throw new Error('Session message unavailable');
        }));
}

type SessionInputLookup = Pick<SourceTranscriptScope, 'scope' | 'sessionId'> & Readonly<{
    localId: string;
    recipient?: ParticipantExecutionRunRecipientRoutingIdentityV1;
    isCurrent?: () => boolean;
}>;

/** Fresh Home check before a caller sends or takes work for the same input identity. */
export function hasQueuedSessionInputAtHome(input: SessionInputLookup) {
    return readSessionInputRowsAtHome(input, true).then(rows =>
        rows.some(row => row.localId === input.localId && row.delivery?.status !== 'discarded'));
}

function readSessionInputRowsAtHome(input: SessionInputLookup, requireConfirmedAbsence?: boolean) {
    return runWithServerAccountScopeRequestGuard({ ...input, staleError: () => new Error('Session input lookup retired') }, async guard =>
        runWithServerRequestAuthorityForServerAccountScope({ scope: input.scope,
            activeRequest: async () => { throw new Error('Session input lookup requires captured Account authority'); },
        }, async authority => {
            guard.check();
            return readRetainedSessionInputRows(
                authority, guard, input.sessionId, input.recipient, requireConfirmedAbsence,
            );
        }));
}

/** Check Pending first because an input can move from there to the transcript. */
export function hasSessionInputAtHome(
    input: SessionInputLookup & { requireConfirmedAbsence: true },
): Promise<boolean | 'pending'>;
export function hasSessionInputAtHome(
    input: SessionInputLookup & { requireConfirmedAbsence?: false },
): Promise<boolean>;
export async function hasSessionInputAtHome(
    input: SessionInputLookup & { requireConfirmedAbsence?: boolean },
): Promise<boolean | 'pending'> {
    const waiting = (await readSessionInputRowsAtHome(input, input.requireConfirmedAbsence)).some(row => row.localId === input.localId);
    if (waiting) return input.requireConfirmedAbsence ? 'pending' : true;
    return await hasSessionMessageAtHome({
        scope: input.scope,
        sessionId: input.sessionId,
        localId: input.localId,
        isCurrent: input.isCurrent ?? (() => true),
        requireConfirmedAbsence: input.requireConfirmedAbsence,
    });
}

/** Existing presentation history only. Never supplies executable target operands. */
async function readSourceInvocation(context: SourceTranscriptContext, sessionId: string, submitLocalId: string) {
    const row = await readSourceRow(context, sessionId, deriveSessionMessageInvocationLocalIdV1(submitLocalId));
    if (row === null) return null;
    const { raw } = row;
    const event = raw?.role === 'agent' && raw.content.type === 'event' ? raw.content.data : null;
    const invocation = readSessionMessageInvocationV1(event);
    if (!invocation || invocation.localId !== submitLocalId || event?.type !== 'message') throw new Error('Source invocation content unavailable');
    return { invocation, text: event.message };
}

/** One event row: the event role cannot enter Pending admission, so it never starts or tells an agent. */
async function persistSourceEvent(context: SourceTranscriptContext, sessionId: string, localId: string, data: AgentEvent) {
    const { authority, guard, encryption, mode } = context;
    const persisted = await persistSessionTranscriptMessage({
        sessionEncryptionMode: mode,
        request: async (path, init) => {
            guard.check();
            const response = await authority.request(path, { ...init, signal: guard.signal }, { retry: 'none' });
            guard.check();
            return response;
        },
        ...(encryption ? { encryptRawRecord: async (raw: unknown) => {
            guard.check(); const sealed = await encryption.encryptRaw(raw); guard.check(); return sealed;
        } } : {}),
    }, { sessionId, localId, createdAt: Date.now(), messageRole: 'event',
        rawRecord: { role: 'agent', content: { type: 'event', id: localId, data } } });
    guard.check();
    return persisted;
}

/** A line the App writes into a Session's transcript, once for its `localId`. */
export async function persistSessionEventMessage(input: SourceTranscriptScope & Readonly<{
    localId: string; data: Extract<AgentEvent, { type: 'message' }>;
}>): Promise<void> {
    await withSourceTranscript(input, async context => {
        if (await readSourceRow(context, input.sessionId, input.localId)) return;
        await persistSourceEvent(context, input.sessionId, input.localId, input.data);
    });
}

/** A transcript edit, never a user input. */
export async function persistSessionMessageInvocation(input: Readonly<{
    scope: ServerAccountScope; sessionId: string; text: string; invocation: SessionMessageInvocationV1;
    isCurrent: () => boolean;
}>) {
    const invocation = SessionMessageInvocationV1Schema.parse(input.invocation);
    const localId = deriveSessionMessageInvocationLocalIdV1(invocation.localId);
    return withSourceTranscript(input, async context => {
        const previous = await readSourceInvocation(context, input.sessionId, invocation.localId);
        if (previous && (previous.text !== input.text || previous.invocation.reply !== invocation.reply
            || !sameStrictJsonValue(normalizeSessionTargetV1(previous.invocation.target), normalizeSessionTargetV1(invocation.target), { omitUndefinedObjectMembers: true }))) {
            throw new Error('Source invocation identity changed');
        }
        const key = (row: SessionMessageInvocationV1['targets'][number]) => {
            const scopeId = resolveServerProfileScopeIdForIdentifier(row.target.serverId);
            return `${scopeId.length}:${scopeId}:${row.target.sessionId.length}:${row.target.sessionId}:${row.localId}`;
        };
        const current = new Map(invocation.targets.map(row => [key(row), row]));
        const presentation = previous?.invocation.targets.length ? { ...previous.invocation,
            targets: previous.invocation.targets.map(row => {
                const next = current.get(key(row));
                return next && (row.immediate.status === 'rejected' || row.immediate.status === 'outcomeUnknown')
                    ? { ...row, immediate: next.immediate } : row;
            }) } : invocation;
        return persistSourceEvent(context, input.sessionId, localId, {
            type: 'message', message: input.text, sessionMessageInvocationV1: presentation,
        });
    });
}
