import { resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { qualifyTranscriptAccountActor, type TranscriptAccountActorMetadata } from '@happier-dev/session-core/messages';
import { fetchSessionMessagesPage } from '@happier-dev/sync-client';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT, type SessionTranscriptGetItem, type SessionTranscriptGetResult } from '@happier-dev/protocol/actions';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { projectTranscriptBodySemanticContent } from '@happier-dev/protocol/sessions/messages/transcriptBodySemanticProjection';
import { projectOwnSessionCaptureRequestV1, readSelectedOwnSessionCaptureRequestsV1 } from '@happier-dev/protocol/workflows';
import { readSessionRollbackRangesV1FromMetadata, findSessionRollbackRange } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { runWithServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { readSessionSnapshotForAuthority, SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { openNamedSessionMessages } from '@/sync/runtime/readStoredSessionContent';
import { captureEncryptionGenerationCurrentness } from '@/sync/encryption/encryption';

type Input = Omit<Parameters<NonNullable<ActionExecutorDeps['sessionTranscriptGet']>>[0], 'context'> & { context?: unknown };
type AppTranscriptItem = SessionTranscriptGetItem & { localId?: string } & TranscriptAccountActorMetadata;
type AppTranscriptOptions = Readonly<{
    includeLocalIds?: true;
    includeAccountActor?: true;
    passive?: true;
    storedRole?: 'user';
    onSession?(session: Awaited<ReturnType<typeof readSessionSnapshotForAuthority>>['session']): void;
}>;
type TranscriptPage = Exclude<SessionTranscriptGetResult, { ok: true }> | (
    Omit<Exclude<Extract<SessionTranscriptGetResult, { ok: true }>, { projection: string }>, 'items'> & {
        items: AppTranscriptItem[];
    }
);
function failure(errorCode: string): Exclude<SessionTranscriptGetResult, { ok: true }> { return { ok: false, errorCode, errorMessage: errorCode }; }
function refuse(code: string): never { throw Object.assign(new Error(code), { code }); }

function readTranscriptPage(authority: ServerAccountRequestAuthority, check: () => void,
    params: Omit<Parameters<typeof fetchSessionMessagesPage>[0], 'requestJson'>) {
    const page = fetchSessionMessagesPage({ ...params, requestJson: async (path, signal) => {
        check();
        const response = await authority.request(path, { signal });
        check();
        if (!response.ok) refuse(response.status === 404 ? 'session_not_found'
            : response.status === 401 || response.status === 403 ? 'session_access_denied' : 'session_transcript_unavailable');
        const value: unknown = await response.json();
        check();
        return value;
    } });
    if (params.messageId === undefined) return page;
    const messageId = params.messageId;
    return page.then(value => {
        if (value.messages.length > 1 || value.messages.some(row => row.id !== messageId)
            || value.hasMore !== false || value.nextBeforeSeq != null || value.nextAfterSeq != null) refuse('session_transcript_unavailable');
        return value;
    });
}

/** A shared reader opens their own authored requests with their existing Session grant and keys. */
export async function readOwnSessionCaptureRequestsForAuthority(params: Readonly<{
    authority: ServerAccountRequestAuthority;
    session: Awaited<ReturnType<typeof readSessionSnapshotForAuthority>>['session'];
    requesterAccountId: string;
    messageIds?: readonly string[];
    assertCurrent: () => void;
    signal?: AbortSignal;
}>) {
    const { authority, session, requesterAccountId, signal } = params;
    const generation = captureEncryptionGenerationCurrentness(authority.context.encryption, authority.scope);
    const check = () => {
        signal?.throwIfAborted();
        params.assertCurrent();
        if (!generation.isCurrent()) refuse('action_account_scope_changed');
    };
    try {
        check();
        if (!session.ownerAccountId) refuse('session_transcript_unavailable');
        if (session.encryptionMode !== 'plain' && session.encryptionMode !== 'e2ee') refuse('session_encryption_not_found');
        const encryption = authority.context.encryption?.getSessionEncryption(session.id) ?? null;
        if (session.encryptionMode === 'e2ee' && !encryption) refuse('session_encryption_not_found');
        const contentContext = session.encryptionMode === 'plain' ? { mode: 'plain' as const } : { mode: 'e2ee' as const, encryption };
        const ownerMetadata = readSessionOwnerMetadataView(session);
        const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(ownerMetadata ?? session.metadata);
        if (params.messageIds) {
            return await readSelectedOwnSessionCaptureRequestsV1({
                sessionId: session.id, ownerAccountId: session.ownerAccountId, requesterAccountId,
                agentTarget, metadata: ownerMetadata, messageIds: params.messageIds,
                readMessage: async messageId => (await readTranscriptPage(authority, check, {
                    sessionId: session.id, scope: 'main', role: 'user', messageId, signal,
                })).messages[0],
                openMessage: async row => {
                    const [opened] = await openNamedSessionMessages(contentContext, [row], signal);
                    check();
                    if (opened?.status !== 'ready') return refuse('session_transcript_content_unavailable');
                    return opened.value;
                },
            });
        }
        const rollback = readSessionRollbackRangesV1FromMetadata(ownerMetadata)?.ranges ?? [];
        const items: NonNullable<ReturnType<typeof projectOwnSessionCaptureRequestV1>>[] = [];
        let afterSeq = 0;
        while (true) {
            const page = await readTranscriptPage(authority, check, { sessionId: session.id, scope: 'main', roles: ['user'],
                limit: SESSION_TRANSCRIPT_GET_MAX_LIMIT, afterSeq, signal });
            const rows = page.messages.filter(row => !findSessionRollbackRange(row.seq, rollback));
            const opened = await openNamedSessionMessages(contentContext, rows, signal);
            check();
            for (const [index, row] of rows.entries()) {
                const content = opened[index];
                if (content?.status !== 'ready') refuse('session_transcript_content_unavailable');
                const item = projectOwnSessionCaptureRequestV1({ sessionId: session.id,
                    ownerAccountId: session.ownerAccountId, requesterAccountId, row, opened: content.value, agentTarget: agentTarget ?? undefined });
                if (item) items.push(item);
            }
            if (page.hasMore === false) return { kind: 'session_sources' as const, items };
            if (!page.hasMore || page.nextAfterSeq == null || page.nextAfterSeq <= afterSeq) refuse('session_transcript_unavailable');
            afterSeq = page.nextAfterSeq;
        }
    } catch (error) {
        const errorCode = readTranscriptErrorCode(error, signal);
        return { ok: false as const, errorCode, error: errorCode };
    }
}

function readTranscriptErrorCode(error: unknown, signal?: AbortSignal): string {
    return signal?.aborted ? 'canceled' : error instanceof SessionSnapshotReadError ? error.errorCode
        : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'session_transcript_unavailable';
}

/** The Action's exact-Home reader uses current grants and committed rows, independently of the loaded UI window. */
export async function readSessionTranscriptForAction(
    input: Input, scope: ServerAccountScope, appOptions?: AppTranscriptOptions,
): Promise<TranscriptPage> {
    if (input.projection) return failure('external_shareable_projection_unavailable');
    const direction = input.direction ?? 'before';
    // Reading forward starts at the beginning: without a position, Home answers with the newest rows.
    const cursor = input.cursor != null ? Number(input.cursor)
        : direction === 'after' && input.messageId === undefined ? 0 : undefined;
    if (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 0 || (input.cursor != null && String(cursor) !== input.cursor))) return failure('invalid_cursor');
    try {
        return await runWithServerAccountScopeRequestGuard({ scope, signal: input.signal,
            staleError: () => Object.assign(new Error('Session transcript scope retired'), { code: 'action_account_scope_changed' }),
        }, async guard => runWithServerRequestAuthorityForServerAccountScope({ scope, signal: guard.signal,
            activeRequest: async () => { throw new Error('Transcript requires captured Account authority'); },
        }, async authority => {
            const encryptionCurrentness = captureEncryptionGenerationCurrentness(authority.context.encryption, scope);
            const check = () => { guard.check(); if (!encryptionCurrentness.isCurrent()) refuse('action_account_scope_changed'); };
            const { session } = await readSessionSnapshotForAuthority({ authority, sessionId: input.sessionId, includeTurns: false, signal: guard.signal,
                isCurrent: () => { check(); return true; },
                ...(appOptions?.passive ? { claimUnopenedStepSession: false, includeMetadataTupleMutationSnapshot: false } : {}) });
            check();
            if (session.access?.capabilities.readTranscript !== true) return failure('session_access_denied');
            appOptions?.onSession?.(session);
            if (session.encryptionMode !== 'plain' && session.encryptionMode !== 'e2ee') return failure('session_encryption_not_found');
            const encryption = authority.context.encryption?.getSessionEncryption(input.sessionId) ?? null;
            const contentContext = session.encryptionMode === 'plain' ? { mode: 'plain' as const } : { mode: 'e2ee' as const, encryption };
            if (contentContext.mode === 'e2ee' && !encryption) return failure('session_encryption_not_found');
            const page = await readTranscriptPage(authority, check, { sessionId: input.sessionId, scope: input.scope ?? 'main',
                ...(input.sidechainId ? { sidechainId: input.sidechainId } : {}),
                ...(appOptions?.storedRole ? { role: appOptions.storedRole } : {}),
                ...(input.messageId === undefined ? { limit: input.limit ?? SESSION_TRANSCRIPT_GET_MAX_LIMIT } : { messageId: input.messageId }),
                ...(cursor === undefined ? {} : direction === 'after' ? { afterSeq: cursor } : { beforeSeq: cursor }),
                signal: guard.signal });
            if (page.hasMore === undefined) return failure('session_transcript_unavailable');
            // Home answers a backward read newest first; every page of this Action reads oldest first.
            const rows = [...page.messages].sort((left, right) => left.seq - right.seq);
            const openedRows = await openNamedSessionMessages(contentContext, rows, guard.signal);
            check();
            const items: AppTranscriptItem[] = [];
            let payloadTruncations = 0;
            for (let index = 0; index < rows.length; index += 1) {
                const row = rows[index]!;
                const opened = openedRows[index]!;
                if (opened.status !== 'ready') return failure('session_transcript_content_unavailable');
                const body = projectTranscriptBodySemanticContent(opened.value);
                if (!body) continue;
                const role = body.semanticRole;
                if (role === 'user' || role === 'assistant') { if (input.roles && !input.roles.includes(role)) continue; }
                else if (role === 'tool' ? input.includeTools !== true : role === 'reasoning' ? input.includeReasoning !== true : input.includeEvents !== true) continue;
                const maxChars = input.maxCharsPerMessage;
                const truncated = maxChars != null && ((body.text?.length ?? 0) > maxChars || (body.summary?.length ?? 0) > maxChars);
                let raw: unknown;
                let rawTruncated = false;
                if (input.includeRaw || input.includeStructuredPayload) {
                    raw = opened.value;
                    if (input.maxRawPayloadChars != null) {
                        const serialized = JSON.stringify(raw);
                        if (serialized.length > input.maxRawPayloadChars) {
                            raw = serialized.slice(0, input.maxRawPayloadChars); rawTruncated = true; payloadTruncations++;
                        }
                    }
                }
                items.push({ id: row.id, seq: row.seq, createdAt: row.createdAt, semanticRole: role, role, kind: body.kind,
                    ...(appOptions?.includeLocalIds && row.localId ? { localId: row.localId } : {}),
                    ...(appOptions?.includeAccountActor ? { accountActor: qualifyTranscriptAccountActor(row.accountActor, scope.serverId) } : {}),
                    ...(row.messageRole ? { storedMessageRole: row.messageRole } : {}),
                    ...(body.text !== undefined ? { text: maxChars == null ? body.text : body.text.slice(0, maxChars) } : {}),
                    ...(body.summary !== undefined ? { summary: maxChars == null ? body.summary : body.summary.slice(0, maxChars) } : {}),
                    ...(body.provider ? { provider: body.provider } : {}), ...(body.toolName ? { toolName: body.toolName } : {}),
                    ...(body.callId ? { callId: body.callId } : {}), ...(truncated ? { truncated: true } : {}),
                    ...(raw !== undefined ? { raw } : {}), ...(rawTruncated ? { rawTruncated: true } : {}),
                });
            }
            const nextSeq = direction === 'after' ? page.nextAfterSeq : page.nextBeforeSeq;
            if (page.hasMore && (nextSeq == null || nextSeq === cursor)) return failure('session_transcript_unavailable');
            check();
            return { ok: true, sessionId: input.sessionId, items, hasMore: page.hasMore,
                nextCursor: page.hasMore && nextSeq != null ? String(nextSeq) : null,
                diagnostics: { rawRowsScanned: page.messages.length, pagesFetched: 1, scanLimitReached: false, payloadTruncations } };
        }));
    } catch (error) {
        return failure(readTranscriptErrorCode(error, input.signal));
    }
}
