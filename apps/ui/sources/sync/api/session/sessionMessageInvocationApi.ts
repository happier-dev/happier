import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY, HomePictureUploadIdsV1Schema } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { readSessionMessageByLocalId } from './readSessionMessageByLocalId';
import { persistSessionTranscriptMessage } from '@happier-dev/session-core/messages';
import { SessionMessageInvocationV1Schema, deriveSessionMessageInvocationLocalIdV1,
    readSessionMessageInvocationV1, type SessionMessageInvocationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { readSessionSnapshotForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { readStoredSessionMessage } from '@/sync/runtime/readStoredSessionContent';
import type { ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { ServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import type { Encryption } from '@/sync/encryption/encryption';
import { normalizeSessionTargetV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

type SourceTranscriptScope = Readonly<{ scope: ServerAccountScope; sessionId: string; isCurrent: () => boolean }>;
type SourceTranscriptContext = Readonly<{
    authority: ServerAccountRequestAuthority; guard: ServerAccountScopeRequestGuard;
    mode: 'plain' | 'e2ee'; encryption: ReturnType<Encryption['getSessionEncryption']>;
}>;
export async function withSourceTranscript<TResult>(input: SourceTranscriptScope, operation: (context: SourceTranscriptContext) => Promise<TResult>): Promise<TResult> {
    return runWithServerAccountScopeRequestGuard({ ...input, staleError: () => new Error('Composer submission retired') }, async guard =>
        runWithServerRequestAuthorityForServerAccountScope({ scope: input.scope,
            activeRequest: async () => { throw new Error('Source transcript requires captured Account authority'); },
        }, async authority => {
            guard.check();
            const { session } = await readSessionSnapshotForAuthority({ authority, sessionId: input.sessionId,
                includeTurns: false, signal: guard.signal, isCurrent: guard.isCurrent });
            guard.check();
            const encryption = authority.context.encryption?.getSessionEncryption(input.sessionId) ?? null;
            if (session.encryptionMode !== 'plain' && !encryption) throw new Error('Source transcript key unavailable');
            return operation({ authority, guard, encryption, mode: session.encryptionMode === 'plain' ? 'plain' : 'e2ee' });
        }));
}

async function readSourceRow(context: SourceTranscriptContext, sessionId: string, localId: string, includeRetainedInput = false) {
    const { authority, guard, mode, encryption } = context;
    const response = await readSessionMessageByLocalId(authority.request, sessionId, localId, guard.signal, includeRetainedInput);
    guard.check();
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('Source invocation unavailable');
    const payload: unknown = await response.json();
    const row = payload && typeof payload === 'object' && 'message' in payload ? SessionMessageV1Schema.safeParse(payload.message) : null;
    if (!row?.success || row.data.localId !== localId) throw new Error('Source invocation identity unavailable');
    const opened = await readStoredSessionMessage({ message: row.data, sessionEncryptionMode: mode,
        ...(encryption ? { decryptMessage: (message: typeof row.data) => encryption.decryptMessage(message) } : {}) });
    guard.check();
    return { raw: opened?.content, receipt: row.data.inputAdmissionReceipt, messageRole: row.data.messageRole };
}

/** A matching message can already be waiting at Home or be stored under a different envelope. */
export async function readConflictingSessionMessageArrival(
    { message, expectedHomePictureUploadIds, ...source }: SourceTranscriptScope & Readonly<{
        localId: string;
        message: string;
        expectedHomePictureUploadIds?: readonly string[];
    }>,
): Promise<'arrived' | 'absent' | 'different'> {
    return withSourceTranscript(source, async context => {
        const includesPictures = expectedHomePictureUploadIds !== undefined;
        const row = await readSourceRow(context, source.sessionId, source.localId, includesPictures);
        const raw = row?.raw;
        if (raw?.role !== 'user' || raw.content.type !== 'text') return 'absent';
        if (raw.content.text !== message) return 'different';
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
export async function hasSessionMessageAtHome({ localId, ...input }: SourceTranscriptScope & Readonly<{ localId: string }>): Promise<boolean> {
    return runWithServerAccountScopeRequestGuard({ ...input, staleError: () => new Error('Composer submission retired') }, async guard =>
        runWithServerRequestAuthorityForServerAccountScope({ scope: input.scope,
            activeRequest: async () => { throw new Error('Source transcript requires captured Account authority'); },
        }, async authority => {
            const response = await readSessionMessageByLocalId(authority.request, input.sessionId, localId, guard.signal);
            guard.check();
            if (!response.ok && response.status !== 404) throw new Error('Session message unavailable');
            return response.ok;
        }));
}

/** Whether Home accepted this input id. Check Pending first because an input can move from there to the transcript. */
export async function hasSessionInputAtHome(
    input: Pick<SourceTranscriptScope, 'scope' | 'sessionId'> & Readonly<{ localId: string }>,
): Promise<boolean> {
    const waiting = await runWithServerAccountScopeRequestGuard({ ...input, staleError: () => new Error('Session input lookup retired') }, async guard =>
        runWithServerRequestAuthorityForServerAccountScope({ scope: input.scope,
            activeRequest: async () => { throw new Error('Session input lookup requires captured Account authority'); },
        }, async authority => {
            guard.check();
            const pendingResponse = await authority.request(
                `/v2/sessions/${encodeURIComponent(input.sessionId)}/pending?includeDiscarded=1`,
                { method: 'GET', signal: guard.signal }, { retry: 'none' });
            guard.check();
            if (pendingResponse.ok) {
                const payload: unknown = await pendingResponse.json();
                guard.check();
                const pending = payload && typeof payload === 'object' && 'pending' in payload ? payload.pending : null;
                if (!Array.isArray(pending)) throw new Error('Session Pending input lookup returned an invalid response');
                return pending.some((row: unknown) =>
                    row && typeof row === 'object' && 'localId' in row && row.localId === input.localId);
            }
            if (pendingResponse.status !== 404) throw new Error('Session Pending input unavailable');
            return false;
        }));
    return waiting || await hasSessionMessageAtHome({ ...input, isCurrent: () => true });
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

/** A transcript edit, never a user input: the existing event role cannot enter Pending admission. */
export async function persistSessionMessageInvocation(input: Readonly<{
    scope: ServerAccountScope; sessionId: string; text: string; invocation: SessionMessageInvocationV1;
    isCurrent: () => boolean;
}>) {
    const invocation = SessionMessageInvocationV1Schema.parse(input.invocation);
    const localId = deriveSessionMessageInvocationLocalIdV1(invocation.localId);
    return withSourceTranscript(input, async context => {
        const { authority, guard, encryption, mode } = context;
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
        }, { sessionId: input.sessionId, localId, createdAt: Date.now(), messageRole: 'event',
            rawRecord: { role: 'agent', content: { type: 'event', id: localId, data: {
                type: 'message', message: input.text, sessionMessageInvocationV1: presentation,
            } } } });
        guard.check();
        return persisted;
    });
}
