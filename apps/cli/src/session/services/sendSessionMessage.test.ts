import type { SessionTurnsProjectionV1, SessionTurnV1 } from '@happier-dev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('sendSessionMessage', () => {
    beforeEach(() => {
        vi.doMock('@/api/session/pendingQueueV2Transport', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/api/session/pendingQueueV2Transport')>(),
            enqueuePendingQueueV2MessageViaHttp: vi.fn(async () => undefined),
        }));
    });

    afterEach(() => {
        vi.doUnmock('@/api/session/pendingQueueV2Transport');
        vi.resetModules();
        vi.clearAllMocks();
    });

    type SendWaitRowsOptions = Readonly<{
        limit100RowsByCall?: readonly (readonly unknown[])[];
        sessionSnapshot?: Record<string, unknown>;
        fetchTurns?: () => Promise<SessionTurnsProjectionV1 | null>;
        waitForIdle?: (request: { signal?: AbortSignal; timeoutMs: number }) => Promise<{ idle: true; observedAt: number }>;
        timeoutMs?: number;
    }>;

    async function sendAndWaitForRowsAfterCurrentUser(
        rowsAfterUser: readonly unknown[],
        options: SendWaitRowsOptions = {},
    ) {
        const userMessageRow = {
            id: 'msg-user',
            localId: 'local-user',
            seq: 7,
            createdAt: 100,
            updatedAt: 100,
            content: { t: 'plain' as const, v: { role: 'user' } },
        };
        let limit100CallCount = 0;
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async (request: Readonly<{ limit?: number }>) => {
            if (request.limit === 100) {
                const scriptedRows = options.limit100RowsByCall;
                const selectedRows = scriptedRows && scriptedRows.length > 0
                    ? scriptedRows[Math.min(limit100CallCount, scriptedRows.length - 1)]
                    : rowsAfterUser;
                limit100CallCount += 1;
                return [
                    userMessageRow,
                    ...(selectedRows ?? []).map((value, index) => ({
                        id: `msg-after-${index + 1}`,
                        localId: null,
                        seq: 8 + index,
                        createdAt: 101 + index,
                        updatedAt: 101 + index,
                        content: { t: 'plain' as const, v: value },
                    })),
                ];
            }
            return [userMessageRow];
        });
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => userMessageRow);
        const defaultSessionSnapshot = {
            id: 'sess-1',
            active: true,
            agentState: null,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 99,
            lastRuntimeIssue: null,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        };
        const fetchSessionTurnsProjection = vi.fn(options.fetchTurns ?? (async () => null));
        const fetchSessionById = vi.fn(async () => ({
            ...defaultSessionSnapshot,
            ...(options.sessionSnapshot ?? {}),
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({ fetchSessionById, fetchSessionTurnsProjection }));
        const callSessionRpc = vi.fn(async (params: { request: { selector: { localId: string } } }) => ({ ok: true, result: 'dispatch_issued', localId: params.request.selector.localId }));
        const waitForIdleViaSocket = vi.fn(options.waitForIdle ?? (async () => ({ idle: true as const, observedAt: 456 })));

        vi.doMock('@/api/session/fetchEncryptedTranscriptWindow', () => ({
            fetchEncryptedTranscriptPageAfterSeq,
            fetchEncryptedTranscriptPageLatest,
        }));
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted: vi.fn(async () => undefined),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', () => ({
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const { logger } = await import('@/ui/logger');
        const infoFile = vi.spyOn(logger, 'infoFile').mockImplementation(() => undefined);
        const machineKey = new Uint8Array(32).fill(1);

        const result = await sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: true,
            timeoutMs: options.timeoutMs ?? 50,
            localId: 'local-user',
        });

        return {
            result,
            fetchEncryptedTranscriptPageAfterSeq,
            waitForIdleViaSocket,
            fetchSessionTurnsProjection,
            infoFile,
        };
    }

    function rawLifecycle(type: string, issue?: Record<string, unknown>) {
        return {
            role: 'agent',
            content: {
                type: 'acp',
                data: { type, id: 'turn-1', ...(issue ? { issue } : {}) },
            },
        };
    }

    function rawEventLifecycle(type: string) {
        return {
            role: 'event',
            content: {
                type: 'event',
                data: { type, id: 'turn-1' },
            },
        };
    }

    function rawAcpMessage(message: string) {
        return {
            role: 'agent',
            content: {
                type: 'acp',
                provider: 'pi',
                data: { type: 'message', message },
            },
        };
    }

    function rawRuntimeIssueMessage(message: string) {
        return {
            role: 'agent',
            content: {
                type: 'acp',
                provider: 'claude',
                data: { type: 'message', message },
            },
            meta: {
                sentFrom: 'cli',
                source: 'runtime',
                runtimeIssueCode: 'claude_authentication_failed',
                runtimeIssueSource: 'auth_error',
                runtimeIssueProvider: 'claude',
            },
        };
    }

    it('rejects an implicit send before enqueue when the target mode exceeds the caller permission ceiling', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => undefined);
        const callSessionRpc = vi.fn(async () => ({ ok: true }));

        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async ({ idOrPrefix }: { idOrPrefix: string }) => ({
                ok: true,
                sessionId: idOrPrefix,
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: idOrPrefix,
                    active: true,
                    encryptionMode: 'plain',
                    metadata: JSON.stringify({
                        permissionMode: idOrPrefix === 'higher-target' ? 'safe-yolo' : 'default',
                        permissionModeUpdatedAt: 10,
                    }),
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'higher-target',
            message: 'do privileged work',
            wait: false,
            timeoutMs: 1,
            permissionModeCeiling: 'default',
        })).resolves.toEqual({
            ok: false,
            code: 'permission_escalation_denied',
        });

        expect(enqueuePendingQueueV2MessageViaHttp).not.toHaveBeenCalled();
        expect(callSessionRpc).not.toHaveBeenCalled();

    });

    function rawClaudeOutput(params: Readonly<{
        content: readonly unknown[];
        stopReason?: string;
    }>) {
        return {
            role: 'agent',
            content: {
                type: 'output',
                data: {
                    type: 'assistant',
                    message: {
                        role: 'assistant',
                        content: params.content,
                        ...(params.stopReason ? { stop_reason: params.stopReason } : {}),
                    },
                },
            },
        };
    }

    describe('native terminal handoff', () => {
        const sessionId = 'cmx1c6x9x04zupu070msxvc4p';
        const localId = 'local-user';
        const observedLocalId = 'provider-user-prompt:sent';

        function row(seq: number, localId: string | null, value: unknown) {
            return { id: `msg-${seq}`, seq, localId, createdAt: seq * 10, updatedAt: seq * 10, content: { t: 'plain', v: value } };
        }

        function observed(seq: number, localId: string, text: string, handoffLocalId?: string | null) {
            return row(seq, localId, {
                role: 'user',
                content: { type: 'text', text },
                meta: {
                    providerObservedUserPrompt: true,
                    ...(handoffLocalId === undefined ? {} : { providerObservedUserPromptHandoff: { v: 1, localId: handoffLocalId } }),
                },
            });
        }

        async function send(options: { observedText?: string; observedHandoff?: string | null; lateHandoff?: string | null; pending?: boolean; unknownSeq?: boolean; noMatch?: boolean; commitRace?: boolean; noCompletion?: boolean; onCompletionRead?: () => void; untaggedRunner?: boolean; lateDuplicate?: boolean; scanErrors?: unknown[]; exactResults?: unknown[]; timeoutMs?: number; lookupError?: unknown; pendingErrors?: unknown[] } = {}) {
            const scanErrors = [...(options.scanErrors ?? [])];
            const pendingErrors = [...(options.pendingErrors ?? [])];
            const exactResults = [...(options.exactResults ?? [])];
            const exactRow = row(16, localId, { role: 'user' });
            const rows = [
                observed(10, 'stale', 'hello\nworld'),
                observed(11, 'terminal', 'different prompt'),
                row(12, null, rawLifecycle('task_complete')),
                row(13, 'unmarked', { role: 'user', content: { type: 'text', text: 'hello\nworld' } }),
                ...(options.noMatch ? [] : [observed(14, observedLocalId, options.observedText ?? 'hello\nworld', options.untaggedRunner ? undefined : options.observedHandoff === undefined ? localId : options.observedHandoff)]),
                row(15, null, { ...rawAcpMessage('reply'), meta: { happierStreamSegmentV1: { v: 1, segmentId: 'stream' } } }),
                ...(options.commitRace ? [exactRow] : []),
                ...(options.lateDuplicate ? [observed(16, 'provider-user-prompt:late', 'hello\nworld', options.lateHandoff)] : []),
                ...(options.noCompletion ? [] : [row(17, null, rawLifecycle('task_complete'))]),
            ];
            const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async ({ afterSeq, limit }: { afterSeq: number; limit: number }) => {
                if (afterSeq === 14 && limit === 100) options.onCompletionRead?.();
                if (afterSeq === 10 && limit === 100 && scanErrors.length > 0) throw scanErrors.shift();
                return rows.filter((row) => row.seq > afterSeq);
            });
            const readPendingQueueV2DeliveryByLocalIdFromServer = vi.fn(async () => {
                if (pendingErrors.length > 0) throw pendingErrors.shift();
                return options.pending ? { status: 'queued' } : null;
            });
            const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async (params: { onError?: (error: unknown) => void }) => {
                if (options.lookupError !== undefined) params.onError?.(options.lookupError);
                return null;
            });
            const findTranscriptEncryptedMessageByLocalIdV2 = vi.fn(async () => exactResults.length > 0
                ? exactResults.shift()
                : options.commitRace
                    ? { type: 'found', message: exactRow }
                    : { type: 'not_found' });
            const waitForIdleViaSocket = vi.fn(async () => ({ idle: true, observedAt: 180 }));
            const fetchSessionById = vi.fn(async () => ({
                id: sessionId, active: true, encryptionMode: 'plain', metadata: '{}', agentState: null,
                latestTurnStatus: 'failed', latestTurnStatusObservedAt: 120,
                seq: options.unknownSeq ? undefined : 10,
            }));
            vi.doMock('@/api/session/fetchEncryptedTranscriptWindow', () => ({ fetchEncryptedTranscriptPageAfterSeq }));
            vi.doMock('@/api/session/transcriptMessageLookup', () => ({
                waitForTranscriptEncryptedMessageByLocalId,
                findTranscriptEncryptedMessageByLocalIdV2,
            }));
            vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
                enqueuePendingQueueV2MessageViaHttp: vi.fn(async () => (
                    { didWrite: true, terminal: false, suppressed: false }
                )),
                readPendingQueueV2DeliveryByLocalIdFromServer,
            }));
            vi.doMock('@/session/transport/http/sessionsHttp', () => ({ fetchSessionById, fetchSessionTurnsProjection: async () => null }));
            vi.doMock('@/session/transport/socket/sessionSocketAgentState', () => ({ waitForIdleViaSocket }));
            vi.doUnmock('./resolveSessionTransportContext');

            const { sendSessionMessage } = await import('./sendSessionMessage');
            const { logger } = await import('@/ui/logger');
            const infoFile = vi.spyOn(logger, 'infoFile').mockImplementation(() => undefined);
            const machineKey = new Uint8Array(32).fill(1);
            const result = await sendSessionMessage({
                credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
                idOrPrefix: sessionId,
                message: ' hello\r\nworld ',
                wait: true,
                timeoutMs: options.timeoutMs ?? (options.pending || options.noMatch || options.unknownSeq || options.noCompletion || options.observedHandoff === null ? 80 : 1_000),
                localId,
            });
            return { result, fetchEncryptedTranscriptPageAfterSeq, readPendingQueueV2DeliveryByLocalIdFromServer, waitForTranscriptEncryptedMessageByLocalId, findTranscriptEncryptedMessageByLocalIdV2, waitForIdleViaSocket, infoFile };
        }

        it('logs the first exact lookup failure once and keeps waiting', async () => {
            const lookupError = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
            const { result, waitForTranscriptEncryptedMessageByLocalId, infoFile } = await send({ pending: true, lookupError });
            expect(result).toEqual({ ok: false, code: 'timeout' });
            expect(waitForTranscriptEncryptedMessageByLocalId.mock.calls.length).toBeGreaterThan(1);
            expect(infoFile).toHaveBeenCalledOnce();
            expect(infoFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ source: 'exact_lookup' }));
        });

        it('logs a failing Pending projection read once and keeps waiting', async () => {
            const { AxiosError } = await import('axios');
            const unavailable = () => new AxiosError('Request failed for "hello world"', 'ERR_BAD_RESPONSE', undefined, undefined, {
                status: 503, statusText: 'Service Unavailable', headers: {}, config: {} as never, data: { error: 'unavailable' },
            });
            const { result, readPendingQueueV2DeliveryByLocalIdFromServer, infoFile } = await send({ pendingErrors: [unavailable(), unavailable()] });
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
            expect(readPendingQueueV2DeliveryByLocalIdFromServer).toHaveBeenCalledTimes(3);
            expect(infoFile).toHaveBeenCalledOnce();
            expect(infoFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ source: 'pending_projection', httpStatus: 503 }));
            const logged = JSON.stringify(infoFile.mock.calls);
            expect(logged).not.toContain('hello');
        });

        it('ends the wait on an authentication failure from the Pending projection without logging it', async () => {
            const { HttpStatusError } = await import('@/api/client/httpStatusError');
            const { result, infoFile, findTranscriptEncryptedMessageByLocalIdV2 } = await send({ pendingErrors: [new HttpStatusError(401, 'Unauthorized (401)')] });
            expect(result).toEqual({ ok: false, code: 'wait_failed', message: 'Unauthorized (401)' });
            expect(infoFile).not.toHaveBeenCalled();
            expect(findTranscriptEncryptedMessageByLocalIdV2).not.toHaveBeenCalled();
        });

        it('logs a failing observed-prompt scan read once and keeps retrying', async () => {
            const readError = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
            const { result, fetchEncryptedTranscriptPageAfterSeq, infoFile } = await send({ scanErrors: [readError(), readError()] });
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
            expect(fetchEncryptedTranscriptPageAfterSeq.mock.calls.filter(([request]) => request.afterSeq === 10 && request.limit === 100)).toHaveLength(3);
            expect(infoFile).toHaveBeenCalledOnce();
            expect(infoFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ source: 'observed_prompt_scan', errorCode: 'ECONNRESET' }));
            const logged = JSON.stringify(infoFile.mock.calls);
            expect(logged).not.toContain('hello');
            expect(logged).not.toContain('world');
        });

        it('logs only the classification of a read failure, never its message', async () => {
            const readError = Object.assign(new Error('failed for "hello world" with Authorization tok_sk-live-9f8e7d6c5b'), { code: 'ECONNRESET' });
            const { result, infoFile } = await send({ scanErrors: [readError] });
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
            expect(infoFile).toHaveBeenCalledOnce();
            expect(infoFile).toHaveBeenCalledWith(expect.any(String), {
                sessionId,
                source: 'observed_prompt_scan',
                errorName: 'Error',
                errorCode: 'ECONNRESET',
            });
            const logged = JSON.stringify(infoFile.mock.calls);
            expect(logged).not.toContain('hello');
            expect(logged).not.toContain('tok_sk-live-9f8e7d6c5b');
        });

        it('logs each distinct unhealthy or malformed exact lookup once and keeps retrying', async () => {
            const timeoutError = Object.assign(new Error('timeout of 250ms exceeded'), { code: 'ECONNABORTED' });
            const { result, findTranscriptEncryptedMessageByLocalIdV2, infoFile } = await send({
                timeoutMs: 3_000,
                exactResults: [
                    { type: 'unhealthy', reason: 'timeout', error: timeoutError },
                    { type: 'unhealthy', reason: 'timeout', error: timeoutError },
                    { type: 'protocol_error', error: new Error('Malformed transcript lookup response') },
                ],
            });
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
            expect(findTranscriptEncryptedMessageByLocalIdV2).toHaveBeenCalledTimes(4);
            expect(infoFile).toHaveBeenCalledTimes(2);
            expect(infoFile).toHaveBeenNthCalledWith(1, expect.any(String), expect.objectContaining({ source: 'exact_lookup', outcome: 'unhealthy:timeout', errorCode: 'ECONNABORTED' }));
            expect(infoFile).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({ source: 'exact_lookup', outcome: 'protocol_error' }));
            const logged = JSON.stringify(infoFile.mock.calls);
            expect(logged).not.toContain('hello');
            expect(logged).not.toContain('world');
        });

        it('propagates an authentication failure from the exact lookup without logging it', async () => {
            const { HttpStatusError } = await import('@/api/client/httpStatusError');
            const { result, infoFile, fetchEncryptedTranscriptPageAfterSeq } = await send({
                exactResults: [{ type: 'auth_failed', error: new HttpStatusError(401, 'Unauthorized (401)') }],
            });
            expect(result).toEqual({ ok: false, code: 'wait_failed', message: 'Unauthorized (401)' });
            expect(infoFile).not.toHaveBeenCalled();
            expect(fetchEncryptedTranscriptPageAfterSeq).not.toHaveBeenCalled();
        });

        it('propagates an authentication failure from the observed-prompt scan without logging it', async () => {
            const { HttpStatusError } = await import('@/api/client/httpStatusError');
            const { result, infoFile, waitForIdleViaSocket } = await send({ scanErrors: [new HttpStatusError(401, 'Unauthorized (401)')] });
            expect(result).toEqual({ ok: false, code: 'wait_failed', message: 'Unauthorized (401)' });
            expect(infoFile).not.toHaveBeenCalled();
            expect(waitForIdleViaSocket).not.toHaveBeenCalled();
        });

        it('waits for the matching observed user turn after a handoff', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } = await send();
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenNthCalledWith(1, expect.objectContaining({ afterSeq: 10 }));
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 13, limit: 20 }));
            expect(waitForIdleViaSocket).toHaveBeenCalledOnce();
        });

        it('binds the row the runner attributed to this send even when Pi rewrote its text', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } = await send({
                observedText: 'Expanded template body',
                observedHandoff: localId,
            });
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 13, limit: 20 }));
            expect(waitForIdleViaSocket).toHaveBeenCalledOnce();
        });

        it('skips an identical row attributed to another send and binds the later row attributed to this one', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq } = await send({
                observedHandoff: 'another-send',
                lateDuplicate: true,
                lateHandoff: localId,
            });
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
            // Turn activity is anchored at the attributed row (seq 16), not at the identical row 14.
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 15, limit: 20 }));
            expect(fetchEncryptedTranscriptPageAfterSeq).not.toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 13, limit: 20 }));
        });

        it('never binds an identical row the runner attributed to no handoff', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } = await send({ observedHandoff: null });
            expect(result).toEqual({ ok: false, code: 'timeout' });
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 10 }));
            expect(waitForIdleViaSocket).not.toHaveBeenCalled();
        });

        it('times out when the final transcript read crosses the deadline', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                const { result } = await send({ onCompletionRead: () => vi.setSystemTime(Date.now() + 1_001) });
                expect(result).toEqual({ ok: false, code: 'timeout' });
            } finally {
                vi.useRealTimers();
            }
        });

        it('never scans for an observed row while the sent localId is pending', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq, findTranscriptEncryptedMessageByLocalIdV2 } = await send({ pending: true });
            expect(result).toEqual({ ok: false, code: 'timeout' });
            expect(fetchEncryptedTranscriptPageAfterSeq).not.toHaveBeenCalled();
            expect(findTranscriptEncryptedMessageByLocalIdV2).not.toHaveBeenCalled();
        });

        it('uses the exact materialized row when settlement happens between reads', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq, readPendingQueueV2DeliveryByLocalIdFromServer, findTranscriptEncryptedMessageByLocalIdV2 } = await send({ commitRace: true });
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
            expect(findTranscriptEncryptedMessageByLocalIdV2).toHaveBeenCalledOnce();
            expect(readPendingQueueV2DeliveryByLocalIdFromServer.mock.invocationCallOrder[0]).toBeLessThan(findTranscriptEncryptedMessageByLocalIdV2.mock.invocationCallOrder[0]!);
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenNthCalledWith(1, expect.objectContaining({ afterSeq: 15, limit: 20 }));
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 15, limit: 20 }));
        });

        it('times out when a proven handoff has no matching observed row', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq, readPendingQueueV2DeliveryByLocalIdFromServer, findTranscriptEncryptedMessageByLocalIdV2, waitForIdleViaSocket } = await send({ noMatch: true });
            expect(result).toEqual({ ok: false, code: 'timeout' });
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 10 }));
            expect(readPendingQueueV2DeliveryByLocalIdFromServer).toHaveBeenCalledOnce();
            expect(findTranscriptEncryptedMessageByLocalIdV2).toHaveBeenCalledOnce();
            expect(waitForIdleViaSocket).not.toHaveBeenCalled();
        });

        it('requires completion proof after the bound row even when the session is idle', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket, infoFile } = await send({ noCompletion: true });
            expect(infoFile).not.toHaveBeenCalled();
            expect(result).toEqual({ ok: false, code: 'timeout' });
            expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ afterSeq: 13, limit: 20 }));
            expect(waitForIdleViaSocket).toHaveBeenCalledOnce();
        });

        it('binds exact provider attribution without an admission timestamp', async () => {
            const { result } = await send({ observedHandoff: localId });
            expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
        });

        it('leaves identical rows from older untagged runners unconfirmed', async () => {
            const { result } = await send({ timeoutMs: 80, untaggedRunner: true });
            expect(result).toEqual({ ok: false, code: 'timeout' });
        });

        it('never binds when the pre-admission sequence is unknown', async () => {
            const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } = await send({ unknownSeq: true });
            expect(result).toEqual({ ok: false, code: 'timeout' });
            expect(fetchEncryptedTranscriptPageAfterSeq).not.toHaveBeenCalled();
            expect(waitForIdleViaSocket).not.toHaveBeenCalled();
        });
    });

    it('uses transcript scan after materialized send when refreshed projection is idle', async () => {
        const userMessageRow = {
            id: 'msg-user',
            localId: 'local-user',
            seq: 7,
            createdAt: 100,
            updatedAt: 100,
            content: { t: 'plain' as const, v: { role: 'user' } },
        };
        const assistantMessageRow = {
            id: 'msg-agent',
            localId: null,
            seq: 8,
            createdAt: 101,
            updatedAt: 101,
            content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'text', text: 'done' } } },
        };
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn()
            .mockResolvedValueOnce([userMessageRow])
            .mockResolvedValueOnce([userMessageRow])
            .mockResolvedValue([userMessageRow, assistantMessageRow]);
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => ({ seq: 7 }));
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: '{"requests":{"stale":{"createdAt":1}}}',
            latestTurnStatus: 'completed',
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (params: { request: { selector: { localId: string } } }) => ({ ok: true, result: 'dispatch_issued', localId: params.request.selector.localId }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        vi.doMock('@/api/session/fetchEncryptedTranscriptWindow', () => ({
            fetchEncryptedTranscriptPageAfterSeq,
            fetchEncryptedTranscriptPageLatest,
        }));
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: async () => null,
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted: vi.fn(async () => undefined),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', () => ({
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'in_progress',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: true,
            timeoutMs: 1_000,
        })).resolves.toEqual(expect.objectContaining({
            ok: true,
            sessionId: 'sess-1',
            waited: true,
        }));

        expect(waitForIdleViaSocket).toHaveBeenCalledWith(expect.objectContaining({
            initialTurnActivity: {
                pendingUserTurns: 1,
                activeTaskInFlight: false,
                turnInFlight: true,
            },
        }));
        expect(waitForIdleViaSocket).not.toHaveBeenCalledWith(expect.objectContaining({
            preferProjectionUpdates: true,
        }));
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageLatest).not.toHaveBeenCalled();
    });

    it('does not report waited success when socket idle has no assistant activity after the current user turn', async () => {
        const userMessageRow = {
            id: 'msg-user',
            localId: 'local-user',
            seq: 7,
            createdAt: 100,
            updatedAt: 100,
            content: { t: 'plain' as const, v: { role: 'user' } },
        };
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async () => [userMessageRow]);
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => ({ seq: 7 }));
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: null,
            latestTurnStatus: 'completed',
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (params: { request: { selector: { localId: string } } }) => ({ ok: true, result: 'dispatch_issued', localId: params.request.selector.localId }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        vi.doMock('@/api/session/fetchEncryptedTranscriptWindow', () => ({
            fetchEncryptedTranscriptPageAfterSeq,
            fetchEncryptedTranscriptPageLatest,
        }));
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: async () => null,
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted: vi.fn(async () => undefined),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', () => ({
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: true,
            timeoutMs: 50,
            localId: 'local-user',
        })).resolves.toEqual({
            ok: false,
            code: 'timeout',
        });

        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalled();
    });

    it('returns wait_failed when the current prompt delivery is blocked before transcript materialization', async () => {
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async () => []);
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async (_params: Readonly<{ maxWaitMs: number }>) => null);
        const readPendingQueueV2DeliveryByLocalIdFromServer = vi.fn(async () => ({
            status: 'blocked', reason: 'runtime_disposed_before_delivery',
        }));
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: null,
            latestTurnStatus: 'completed',
            pendingCount: 1,
            pendingBlockedCount: 1,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (params: { request: { selector: { localId: string } } }) => ({ ok: true, result: 'dispatch_issued', localId: params.request.selector.localId }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        vi.doMock('@/api/session/fetchEncryptedTranscriptWindow', () => ({
            fetchEncryptedTranscriptPageAfterSeq,
            fetchEncryptedTranscriptPageLatest,
        }));
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp: vi.fn(async () => undefined),
            materializeNextPendingQueueV2MessageViaHttp: vi.fn(async () => ({
                didMaterialize: false,
                localId: null,
                didWrite: false,
            })),
            readPendingQueueV2DeliveryByLocalIdFromServer,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: async () => null,
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted: vi.fn(async () => undefined),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', () => ({
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingCount: 1,
                    pendingBlockedCount: 1,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: true,
            timeoutMs: 10_000,
            localId: 'local-user',
        })).resolves.toEqual({
            ok: false,
            code: 'wait_failed',
            message: expect.stringContaining('runtime_disposed_before_delivery'),
        });

        expect(waitForTranscriptEncryptedMessageByLocalId).toHaveBeenCalledWith(expect.objectContaining({
            maxWaitMs: expect.any(Number),
        }));
        expect(waitForTranscriptEncryptedMessageByLocalId.mock.calls[0]?.[0]?.maxWaitMs).toBeLessThanOrEqual(250);
        expect(readPendingQueueV2DeliveryByLocalIdFromServer).toHaveBeenCalledWith(expect.objectContaining({
            token: 'token',
            sessionId: 'sess-1',
            localId: 'local-user',
        }));
        expect(waitForIdleViaSocket).not.toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).not.toHaveBeenCalled();
    });

    it('keeps an unavailable pending projection distinct from an authoritative missing prompt', async () => {
        const timeoutMs = 10_000;
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => {
            vi.setSystemTime(Date.now() + timeoutMs);
            return null;
        }).mockResolvedValueOnce(null);
        const readPendingQueueV2DeliveryByLocalIdFromServer = vi.fn(async () => {
            throw new Error('Invalid pending queue delivery status projection');
        });

        vi.doMock('@/api/session/fetchEncryptedTranscriptWindow', () => ({
            fetchEncryptedTranscriptPageAfterSeq: vi.fn(async () => []),
            fetchEncryptedTranscriptPageLatest: vi.fn(async () => []),
        }));
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp: vi.fn(async () => undefined),
            materializeNextPendingQueueV2MessageViaHttp: vi.fn(async () => ({
                didMaterialize: false,
                localId: null,
                didWrite: false,
            })),
            readPendingQueueV2DeliveryByLocalIdFromServer,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc: vi.fn(async (params: { request: { selector: { localId: string } } }) => ({ ok: true, result: 'dispatch_issued', localId: params.request.selector.localId })),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted: vi.fn(async () => undefined),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', () => ({
            waitForIdleViaSocket: vi.fn(async () => ({ idle: true as const, observedAt: 456 })),
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            await expect(sendSessionMessage({
                credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
                idOrPrefix: 'sess-1',
                message: 'hello',
                wait: true,
                timeoutMs,
                localId: 'local-user',
            })).resolves.toMatchObject({
                ok: false,
                code: 'wait_failed',
            });
        } finally {
            vi.useRealTimers();
        }
        expect(readPendingQueueV2DeliveryByLocalIdFromServer).toHaveBeenCalled();
    });

    describe('anchored turns projection fallback', () => {
        const codexRows = [
            { ...rawAcpMessage('reply'), meta: { happierStreamSegmentV1: { v: 1, segmentId: 'stream' } } },
            { role: 'agent', content: { type: 'codex', data: { type: 'token_count' } } },
            { role: 'agent', content: { type: 'event', data: { type: 'ready' } } },
        ];
        const completedTurn: SessionTurnV1 = {
            turnId: 'turn-1', provider: 'codex', status: 'completed',
            startedAt: 100, updatedAt: 103, terminalAt: 103,
            transcriptAnchors: { startUserMessageSeq: 7, endSeqInclusive: 9 },
        };
        const failedTurn: SessionTurnV1 = {
            ...completedTurn,
            status: 'failed',
            lastRuntimeIssue: {
                v: 1, scope: 'primary_session', status: 'failed', code: 'unknown',
                source: 'provider_session_error', occurredAt: 103, sanitizedPreview: 'Provider failed',
            },
        };
        const projection = (turn: SessionTurnV1): SessionTurnsProjectionV1 => ({
            v: 1, sessionId: 'sess-1', updatedAt: 103, turns: [turn],
        });

        it.each([
            ['completion by start sequence', completedTurn, { ok: true, waited: true }],
            ['completion by included user sequence', { ...completedTurn, transcriptAnchors: { userMessageSeqs: [6, 7], endSeqInclusive: 9 } }, { ok: true, waited: true }],
            ['completion without an end anchor', { ...completedTurn, transcriptAnchors: { startUserMessageSeq: 7 } }, { ok: false, code: 'timeout' }],
            ['completion for another prompt', { ...completedTurn, transcriptAnchors: { startUserMessageSeq: 6, userMessageSeqs: [6], endSeqInclusive: 9 } }, { ok: false, code: 'timeout' }],
            ['unanchored completion', { ...completedTurn, transcriptAnchors: undefined }, { ok: false, code: 'timeout' }],
            ['failure', failedTurn, { ok: false, code: 'wait_failed', message: 'Current turn failed: Provider failed' }],
            ['cancellation', { ...completedTurn, status: 'cancelled' }, { ok: false, code: 'wait_failed', message: 'Current turn cancelled' }],
        ] as const)('handles projected %s', async (_label, turn, expected) => {
            const { result } = await sendAndWaitForRowsAfterCurrentUser(codexRows, {
                fetchTurns: async () => projection(turn),
            });

            expect(result).toMatchObject(expected);
        });

        it('uses the exact completed turn despite a later session failure and a neighboring transcript cancellation', async () => {
            const { result } = await sendAndWaitForRowsAfterCurrentUser(
                [...codexRows, { role: 'user' }, rawLifecycle('turn_cancelled')],
                {
                    fetchTurns: async () => projection(completedTurn),
                    sessionSnapshot: { latestTurnStatus: 'failed', latestTurnStatusObservedAt: 200 },
                },
            );

            expect(result).toMatchObject({ ok: true, localId: 'local-user', waited: true });
        });

        it('settles when exact proof arrives while a neighboring turn keeps the session busy', async () => {
            let projectionReads = 0;
            let legacyIdleWaitEnded = false;
            const { result } = await sendAndWaitForRowsAfterCurrentUser(codexRows, {
                timeoutMs: 1_500,
                fetchTurns: async () => ++projectionReads === 1 ? null : projection(completedTurn),
                waitForIdle: async ({ signal, timeoutMs }) => {
                    try {
                        return await new Promise<never>((_, reject) => {
                            const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
                            signal?.addEventListener('abort', () => {
                                clearTimeout(timer);
                                reject(signal.reason);
                            }, { once: true });
                        });
                    } finally {
                        legacyIdleWaitEnded = true;
                    }
                },
            });

            expect(result).toMatchObject({ ok: true, localId: 'local-user', waited: true });
            expect(legacyIdleWaitEnded).toBe(true);
        });

        it('ignores a neighboring completion when the requested turn has no terminal proof', async () => {
            const { result } = await sendAndWaitForRowsAfterCurrentUser(
                [...codexRows, { role: 'user' }, rawLifecycle('task_complete')],
            );

            expect(result).toEqual({ ok: false, code: 'timeout' });
        });

        it('uses the exact failed turn despite a neighboring transcript completion', async () => {
            const { result } = await sendAndWaitForRowsAfterCurrentUser(
                [...codexRows, { role: 'user' }, rawLifecycle('task_complete')],
                { fetchTurns: async () => projection(failedTurn) },
            );

            expect(result).toEqual({ ok: false, code: 'wait_failed', message: 'Current turn failed: Provider failed' });
        });

        it('bounds outcome reads by the remaining wait budget', async () => {
            const startedAt = Date.now();
            const { result, fetchSessionTurnsProjection } = await sendAndWaitForRowsAfterCurrentUser(codexRows, {
                timeoutMs: 1_000,
                fetchTurns: async () => projection(completedTurn),
            });

            expect(result).toMatchObject({ ok: true, waited: true });
            const projectionTimeoutMs = (fetchSessionTurnsProjection.mock.calls[0] as unknown as [{ timeoutMs?: number }])[0].timeoutMs;
            expect(projectionTimeoutMs).toBeGreaterThan(0);
            expect(projectionTimeoutMs).toBeLessThanOrEqual(1_000);

        });

        it('starts no outcome read after the deadline', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                const fetchTurns = vi.fn(async () => {
                    vi.setSystemTime(Date.now() + 10_000);
                    return null;
                });
                const { result, fetchEncryptedTranscriptPageAfterSeq } = await sendAndWaitForRowsAfterCurrentUser(codexRows, { fetchTurns });

                expect(result).toEqual({ ok: false, code: 'timeout' });
                expect(fetchTurns).toHaveBeenCalledOnce();
                const outcomeReads = fetchEncryptedTranscriptPageAfterSeq.mock.calls
                    .filter(([request]) => (request as Readonly<{ limit?: number }>).limit === 100);
                expect(outcomeReads).toHaveLength(0);
            } finally {
                vi.useRealTimers();
            }
        });

        it('ends the wait on an authentication failure from the projection read without logging it', async () => {
            const { HttpStatusError } = await import('@/api/client/httpStatusError');
            const { result, infoFile } = await sendAndWaitForRowsAfterCurrentUser(codexRows, {
                fetchTurns: async () => {
                    throw new HttpStatusError(401, 'Unauthorized (401)');
                },
            });

            expect(result).toEqual({ ok: false, code: 'wait_failed', message: 'Unauthorized (401)' });
            expect(infoFile).not.toHaveBeenCalled();
        });

        it('retries projection read errors at most once per 500 ms', async () => {
            const readTimes: number[] = [];
            const { result, infoFile } = await sendAndWaitForRowsAfterCurrentUser(codexRows, {
                timeoutMs: 2_000,
                fetchTurns: async () => {
                    readTimes.push(Date.now());
                    if (readTimes.length === 1) throw new Error('temporary projection read error');
                    return projection(completedTurn);
                },
            });

            expect(result).toMatchObject({ ok: true, waited: true });
            expect(readTimes).toHaveLength(2);
            expect(readTimes[1] - readTimes[0]).toBeGreaterThanOrEqual(500);
            expect(infoFile).toHaveBeenCalledOnce();
            expect(infoFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ source: 'turns_projection' }));
        });
    });

    it('does not report waited success when socket idle only observed a bare ready event after the current user turn', async () => {
        const userMessageRow = {
            id: 'msg-user',
            localId: 'local-user',
            seq: 7,
            createdAt: 100,
            updatedAt: 100,
            content: { t: 'plain' as const, v: { role: 'user' } },
        };
        const bareReadyRow = {
            id: 'msg-ready',
            localId: null,
            seq: 8,
            createdAt: 101,
            updatedAt: 101,
            content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'event', data: { type: 'ready' } } } },
        };
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async (request: Readonly<{ limit?: number }>) => {
            if (request.limit === 100) {
                return [userMessageRow, bareReadyRow];
            }
            return [userMessageRow];
        });
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => ({ seq: 7 }));
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: null,
            latestTurnStatus: 'completed',
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (params: { request: { selector: { localId: string } } }) => ({ ok: true, result: 'dispatch_issued', localId: params.request.selector.localId }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        vi.doMock('@/api/session/fetchEncryptedTranscriptWindow', () => ({
            fetchEncryptedTranscriptPageAfterSeq,
            fetchEncryptedTranscriptPageLatest,
        }));
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: async () => null,
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted: vi.fn(async () => undefined),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', () => ({
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: true,
            timeoutMs: 50,
            localId: 'local-user',
        })).resolves.toEqual({
            ok: false,
            code: 'timeout',
        });

        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it.each([
        ['task_started', rawLifecycle('task_started')],
        [
            'non-terminal assistant output',
            rawClaudeOutput({
                content: [
                    { type: 'text', text: 'I will inspect the file.' },
                    { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
                ],
                stopReason: 'tool_use',
            }),
        ],
    ] as const)('does not report waited success when only %s follows the current user turn', async (_label, row) => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([row]);

        expect(result).toEqual({
            ok: false,
            code: 'timeout',
        });
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it.each([
        ['turn_failed', rawLifecycle('turn_failed'), 'Current turn failed'],
        ['turn_cancelled', rawLifecycle('turn_cancelled'), 'Current turn cancelled'],
        ['turn_aborted', rawLifecycle('turn_aborted'), 'Current turn aborted'],
    ] as const)('returns wait_failed when structured lifecycle marker %s follows the current user turn', async (_label, row, message) => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([row]);

        expect(result).toEqual({
            ok: false,
            code: 'wait_failed',
            message,
        });
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('returns wait_failed with the runtime issue preview from a structured turn_failed marker', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([
                rawLifecycle('turn_failed', {
                    v: 1,
                    scope: 'primary_session',
                    status: 'failed',
                    code: 'provider_status_error',
                    source: 'provider_status_error',
                    occurredAt: 101,
                    provider: 'pi',
                    sanitizedPreview: 'Pi provider reported assistant_message_end failed without details after prompt acceptance',
                }),
            ]);

        expect(result).toEqual({
            ok: false,
            code: 'wait_failed',
            message: 'Current turn failed: Pi provider reported assistant_message_end failed without details after prompt acceptance',
        });
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('skips legacy sidechain rows before attributing transcript evidence to the requested turn', async () => {
        const { result } = await sendAndWaitForRowsAfterCurrentUser([
            { role: 'user', meta: { sidechainId: 'sidechain-1' } },
            { ...rawLifecycle('turn_failed'), meta: { sidechainId: 'sidechain-1' } },
            rawLifecycle('task_complete'),
        ]);

        expect(result).toMatchObject({ ok: true, waited: true });
    });

    it.each([
        ['task_complete', rawLifecycle('task_complete')],
        [
            'terminal assistant output',
            rawClaudeOutput({
                content: [{ type: 'text', text: 'done' }],
                stopReason: 'end_turn',
            }),
        ],
    ] as const)('reports waited success when %s follows the current user turn', async (_label, row) => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([row]);

        expect(result).toEqual(expect.objectContaining({
            ok: true,
            waited: true,
            sessionId: 'sess-1',
            localId: 'local-user',
        }));
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('keeps an anchored transcript failure despite subsequent task completion in that turn', async () => {
        const { result } = await sendAndWaitForRowsAfterCurrentUser([
            rawAcpMessage('Error: PiRpcCommandResponseTimeoutError: Timed out waiting for Pi RPC response (get_state)'),
            rawLifecycle('turn_failed', { sanitizedPreview: 'Provider session failed' }),
            rawLifecycle('task_complete'),
        ]);

        expect(result).toEqual({ ok: false, code: 'wait_failed', message: 'Current turn failed: Provider session failed' });
    });

    it('returns wait_failed for runtime issue ACP transcript rows', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([
                rawRuntimeIssueMessage('Failed to authenticate. API Error: 401 Invalid authentication credentials'),
            ]);

        expect(result).toEqual(expect.objectContaining({
            ok: false,
            code: 'wait_failed',
        }));
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('returns wait_failed for event-role turn_failed rows after Codex exec-client failure prose', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([
                rawAcpMessage('Error: Plugin exec client process exited'),
                rawEventLifecycle('turn_failed'),
            ]);

        expect(result).toEqual({
            ok: false,
            code: 'wait_failed',
            message: 'Current turn failed',
        });
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('prefers a later failure row over earlier completion proof while polling assistant outcome', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([], {
                // The second poll must start inside the budget; no read starts after the deadline.
                timeoutMs: 1_000,
                limit100RowsByCall: [
                    [],
                    [
                        rawLifecycle('task_complete'),
                        rawLifecycle('turn_failed'),
                    ],
                ],
            });

        expect(result).toEqual({
            ok: false,
            code: 'wait_failed',
            message: 'Current turn failed',
        });
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('does not report waited success when transcript activity is unavailable after local materialization', async () => {
        const userMessageRow = {
            id: 'msg-user',
            localId: 'local-user',
            seq: 7,
            createdAt: 100,
            updatedAt: 100,
            content: { t: 'plain' as const, v: { role: 'user' } },
        };
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async (request: Readonly<{ limit?: number }>) => {
            if (request.limit === 51) {
                return [userMessageRow];
            }
            throw new Error('transcript unavailable');
        });
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => ({ seq: 7 }));
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: '{"requests":{"stale":{"createdAt":1}}}',
            latestTurnStatus: 'completed',
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (params: { request: { selector: { localId: string } } }) => ({ ok: true, result: 'dispatch_issued', localId: params.request.selector.localId }));
        const waitForIdleViaSocket = vi.fn(async (request: Readonly<{
            initialTurnActivity?: Readonly<{ turnInFlight?: boolean }>;
        }>) => {
            if (request.initialTurnActivity?.turnInFlight === false) {
                return { idle: true as const, observedAt: 456 };
            }
            throw new Error('timeout');
        });

        vi.doMock('@/api/session/fetchEncryptedTranscriptWindow', () => ({
            fetchEncryptedTranscriptPageAfterSeq,
            fetchEncryptedTranscriptPageLatest,
        }));
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: async () => null,
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted: vi.fn(async () => undefined),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', () => ({
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        const result = await sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: true,
            timeoutMs: 1_000,
            localId: 'local-user',
        });

        expect(result).toEqual(expect.objectContaining({ ok: false }));
        expect(result).not.toEqual(expect.objectContaining({
            ok: true,
            waited: true,
        }));
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({
            limit: 20,
        }));
        if (waitForIdleViaSocket.mock.calls.length > 0) {
            expect(waitForIdleViaSocket).toHaveBeenCalledWith(expect.objectContaining({
                initialTurnActivity: expect.objectContaining({
                    turnInFlight: true,
                }),
            }));
        }
    });

    it('preserves an explicit requested action for durable delivery, then wakes the canonical owner', async () => {
        const callSessionRpc = vi.fn(async () => ({ ok: true }));
        const sendSessionMessageViaSocketCommitted = vi.fn(async () => undefined);
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => undefined);

        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted,
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: ' connected-service-continuation:test\n',
            requestedAction: { v: 1, kind: 'steer_if_active' },
            wait: false,
            timeoutMs: 1,
        })).resolves.toEqual({
            ok: true,
            sessionId: 'sess-1',
            localId: ' connected-service-continuation:test\n',
            waited: false,
        });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledWith(expect.objectContaining({
            token: 'token',
            sessionId: 'sess-1',
            body: expect.objectContaining({
                localId: ' connected-service-continuation:test\n',
                requestedAction: { v: 1, kind: 'steer_if_active' },
            }),
        }));
        expect(callSessionRpc).toHaveBeenCalledOnce();
        expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: 'sess-1:session.pendingQueue.wake.v1',
            request: { protocolVersion: 1 },
        }));
        expect(sendSessionMessageViaSocketCommitted).not.toHaveBeenCalled();
    });

    it('passes continuation replacement admission to Pending and reports atomic suppression', async () => {
        const callSessionRpc = vi.fn(async () => ({ ok: true }));
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async (_input: unknown) => ({
            didWrite: false,
            terminal: false,
            suppressed: true,
        }));

        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({ enqueuePendingQueueV2MessageViaHttp }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'e2ee',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: 'connected-service-continuation:test',
            requestedAction: { v: 1, kind: 'send_now' },
            pendingAdmissionMode: 'continuation_if_no_queued_user_input',
            wait: false,
            timeoutMs: 1,
        })).resolves.toEqual({
            ok: true,
            sessionId: 'sess-1',
            localId: 'connected-service-continuation:test',
            waited: false,
            suppressed: true,
        });
        await sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: 'connected-service-continuation:test',
            requestedAction: { v: 1, kind: 'send_now' },
            pendingAdmissionMode: 'continuation_if_no_queued_user_input',
            wait: false,
            timeoutMs: 1,
        });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledWith(expect.objectContaining({
            token: 'token',
            sessionId: 'sess-1',
            body: expect.objectContaining({
                localId: 'connected-service-continuation:test',
                requestedAction: { v: 1, kind: 'send_now' },
                deliveryMode: 'continuation_if_no_queued_user_input',
            }),
        }));
        expect(enqueuePendingQueueV2MessageViaHttp.mock.calls[1]?.[0])
            .toEqual(enqueuePendingQueueV2MessageViaHttp.mock.calls[0]?.[0]);
        expect(callSessionRpc).not.toHaveBeenCalled();
    });

    it('rejects an archived session before creating Pending custody or requesting resume', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => undefined);
        const requestInactiveSessionResume = vi.fn(async () => ({ ok: true as const }));

        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./requestInactiveSessionResume', () => ({
            requestInactiveSessionResume,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-archived',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-archived',
                    active: false,
                    archivedAt: 123,
                    encryptionMode: 'plain',
                    path: '/repo',
                    machineId: 'machine-session',
                    metadata: JSON.stringify({
                        agentId: 'claude',
                        path: '/repo',
                        machineId: 'machine-session',
                    }),
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-archived',
            message: 'do not queue this',
            localId: 'archived-local-id',
            wait: false,
            timeoutMs: 1,
        })).resolves.toEqual({
            ok: false,
            code: 'session_archived',
        });

        expect(enqueuePendingQueueV2MessageViaHttp).not.toHaveBeenCalled();
        expect(requestInactiveSessionResume).not.toHaveBeenCalled();
    });

    it('durably enqueues an inactive prompt before one user-authorized resume on its recorded machine', async () => {
        const sendSessionMessageViaSocketCommitted = vi.fn(async () => undefined);
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => undefined);
        const requestInactiveSessionResume = vi.fn(async () => ({ ok: true as const }));

        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc: vi.fn(async () => ({ ok: true })),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted,
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./requestInactiveSessionResume', () => ({
            requestInactiveSessionResume,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: false,
                    encryptionMode: 'plain',
                    path: '/repo',
                    machineId: 'machine-session',
                    seq: 41,
                    metadata: JSON.stringify({
                        agentId: 'claude',
                        path: '/repo',
                        machineId: 'machine-session',
                        claudeSessionId: 'provider-session-1',
                    }),
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: 'connected-service-continuation:test',
            requestedAction: { v: 1, kind: 'enqueue' },
            wait: false,
            timeoutMs: 1,
        })).resolves.toEqual({
            ok: true,
            sessionId: 'sess-1',
            localId: 'connected-service-continuation:test',
            waited: false,
        });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledWith(expect.objectContaining({
            token: 'token',
            sessionId: 'sess-1',
            body: expect.objectContaining({
                localId: 'connected-service-continuation:test',
                requestedAction: { v: 1, kind: 'send_now' },
            }),
        }));
        expect(enqueuePendingQueueV2MessageViaHttp.mock.invocationCallOrder[0]).toBeLessThan(
            requestInactiveSessionResume.mock.invocationCallOrder[0],
        );
        expect(requestInactiveSessionResume).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'sess-1',
            localId: 'connected-service-continuation:test',
            rawSession: expect.objectContaining({
                machineId: 'machine-session',
                path: '/repo',
            }),
            metadata: expect.objectContaining({
                machineId: 'machine-session',
                path: '/repo',
            }),
        }));
        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue later',
            localId: 'connected-service-continuation:pending-only',
            requestedAction: { v: 1, kind: 'enqueue' },
            resumeInactiveSession: false,
            wait: false,
            timeoutMs: 1,
        })).resolves.toEqual({
            ok: true,
            sessionId: 'sess-1',
            localId: 'connected-service-continuation:pending-only',
            waited: false,
        });
        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({
                localId: 'connected-service-continuation:pending-only',
                requestedAction: { v: 1, kind: 'enqueue' },
            }),
        }));
        expect(requestInactiveSessionResume).toHaveBeenCalledTimes(1);
        expect(sendSessionMessageViaSocketCommitted).not.toHaveBeenCalled();
    });

    it('does not resume an inactive session when the durable enqueue reports a terminal replay', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => ({
            didWrite: false,
            terminal: true as const,
        }));
        const requestInactiveSessionResume = vi.fn(async () => ({ ok: true as const }));

        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({ enqueuePendingQueueV2MessageViaHttp }));
        vi.doMock('./requestInactiveSessionResume', () => ({ requestInactiveSessionResume }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: false,
                    encryptionMode: 'plain',
                    path: '/repo',
                    machineId: 'machine-session',
                    metadata: JSON.stringify({ agentId: 'claude', path: '/repo', machineId: 'machine-session' }),
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);
        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: 'already-accepted-local-id',
            wait: false,
            timeoutMs: 1,
        })).resolves.toEqual({
            ok: true,
            sessionId: 'sess-1',
            localId: 'already-accepted-local-id',
            waited: false,
        });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledTimes(1);
        expect(requestInactiveSessionResume).not.toHaveBeenCalled();
    });

    it('retains inactive custody and reports resume failure without an alternate wake or transcript commit', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => undefined);
        const callSessionRpc = vi.fn(async (params: { request: { selector: { localId: string } } }) => ({ ok: true, result: 'dispatch_issued', localId: params.request.selector.localId }));
        const requestInactiveSessionResume = vi.fn(async () => ({
            ok: false as const,
            code: 'timeout' as const,
            message: 'Machine resume acknowledgement timed out',
        }));

        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({ enqueuePendingQueueV2MessageViaHttp }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));
        vi.doMock('./requestInactiveSessionResume', () => ({ requestInactiveSessionResume }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: false,
                    encryptionMode: 'plain',
                    path: '/repo',
                    machineId: 'machine-session',
                    metadata: JSON.stringify({ agentId: 'claude', path: '/repo', machineId: 'machine-session' }),
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);
        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: 'local-timeout',
            wait: false,
            timeoutMs: 1,
        })).resolves.toEqual({
            ok: false,
            code: 'timeout',
            message: 'Machine resume acknowledgement timed out',
        });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledTimes(1);
        expect(requestInactiveSessionResume).toHaveBeenCalledTimes(1);
        expect(callSessionRpc).not.toHaveBeenCalled();
    });

    it('retains pending custody without transcript fallback when the canonical wake is unavailable', async () => {
        const sendSessionMessageViaSocketCommitted = vi.fn(async () => undefined);
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => undefined);

        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc: vi.fn(async () => {
                throw new Error('Socket connect timeout');
            }),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketSendMessage', () => ({
            sendSessionMessageViaSocketCommitted,
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: 'connected-service-continuation:test',
            wait: false,
            timeoutMs: 1,
        })).resolves.toEqual({
            ok: true,
            sessionId: 'sess-1',
            localId: 'connected-service-continuation:test',
            waited: false,
        });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledTimes(1);
        expect(sendSessionMessageViaSocketCommitted).not.toHaveBeenCalled();
    });
});
