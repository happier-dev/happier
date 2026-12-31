import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { encryptSessionPayload, openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';

vi.mock('@/api/session/sockets', () => ({
    createSessionScopedSocketConnection: () => {
        const socket = Object.assign(new EventEmitter(), {
            connected: false, connect: () => {}, disconnect: () => {}, close: () => {},
        });
        return { socket, transport: createSocketTransportAdapter(socket) };
    },
}));
import {
    FeaturesResponseSchema,
    SessionOwnerMetadataV1Schema,
  sealSessionOwnerMetadataEnvelopeV1,
} from '@happier-dev/protocol';

// PR912-PORT reads coherent activity pages. Keep page parsing and reduction real.
function serveTranscriptPages(
    after: (request: { afterSeq: number; limit: number }) => Promise<readonly unknown[]>,
    latest: () => Promise<readonly unknown[]>,
) {
    vi.doUnmock('@/api/session/fetchEncryptedTranscriptWindow');
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const parsed = new URL(String(url));
        if (!parsed.pathname.endsWith('/messages')) throw new Error('Unexpected transcript fixture read');
        const query = parsed.searchParams;
        return { status: 200, data: {
            hasMore: false,
            messages: query.has('afterSeq')
                ? await after({ afterSeq: Number(query.get('afterSeq')), limit: Number(query.get('limit')) })
                : await latest(),
            ...(query.get('projection') === 'activity' ? { activity: {
                pendingCount: 0, pendingBlockedCount: 0, pendingBlockedNoEffectCount: 0,
                pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0, latestTurnStatus: null,
            } } : {}),
        } };
    });
}

describe('sendSessionMessage', () => {
    it.each([
        { name: 'refuses a causal same-Session steer before it creates queued input', causal: true, kind: 'steer_now', outcome: 'refused' },
        { name: 'keeps a person-authored mid-turn steer as steer_now', causal: false, kind: 'steer_now', outcome: 'home' },
        { name: 'keeps a causal Pending Send queued for later delivery', causal: true, kind: 'enqueue', outcome: 'machine' },
    ] as const)('$name', async ({ causal, kind, outcome }) => {
        vi.doUnmock('@/api/session/pendingQueueV2Transport');
        const { createSessionRecordFixture, createAccountEncryptionCurrentnessFixture } = await import('@/testkit/backends/sessionFixtures');
        const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
        const { SessionInputEnqueueResultV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
        const { sendSessionMessage } = await import('./sendSessionMessage');
        const sessionId = 'c111111111111111111111111';
        const serverUrl = 'https://causal-steer.test';
        const session = createSessionRecordFixture({ id: sessionId, active: true, latestTurnStatus: 'in_progress', encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), share: null,
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo', machineId: 'machine-session' } } } });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            if (String(url) === `${serverUrl}/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
            throw new Error('Unexpected Home read');
        });
        const localId = 'exact-steer-input';
        const pendingUrl = `${serverUrl}/v2/sessions/${sessionId}/pending`;
        const writeToHome = vi.spyOn(axios, 'post').mockImplementation(async url => {
            if (String(url) !== pendingUrl) throw new Error('Unexpected Home write');
            return { status: 200, data: { didWrite: true, message: { localId } } };
        });
        const admitOnMachine = vi.fn(async () => ({ status: 'accepted' as const, localId }));
        const result = await runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
            credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId,
            message: 'Input for this Session', localId, wait: false, timeoutMs: 10_000,
            requestedAction: { v: 1, kind }, executionAuthority: causal ? 'account_automation' : 'present_user',
            ...(causal ? { inputAdmission: {
                request: { v: 1, producer: 'sessionAction',
                    sourceSession: { sourceSessionId: sessionId, sourceTurnId: 'source-turn', via: 'action' }, permission: {} },
                provenance: { v: 1, kind: 'happierSession', sourceSessionId: sessionId, via: 'action' },
            } } : {}),
            machineAdmissionTransport: admitOnMachine,
        }));

        if (outcome === 'refused') {
            expect(result.ok).toBe(false);
            expect(SessionInputEnqueueResultV1Schema.parse(result.admissionResult)).toMatchObject({
                status: 'rejected', code: 'session_input_invalid', effectAttempted: false,
                failureCause: { nativeErrorCode: 'steering_unavailable' },
            });
            expect(admitOnMachine).not.toHaveBeenCalled();
            expect(writeToHome).not.toHaveBeenCalled();
            return;
        }
        expect(result).toMatchObject({ ok: true, localId });
        const pendingInput = expect.objectContaining({ localId, requestedAction: { v: 1, kind } });
        if (outcome === 'home') {
            expect(writeToHome).toHaveBeenCalledExactlyOnceWith(pendingUrl, pendingInput, expect.anything());
        } else {
            expect(admitOnMachine).toHaveBeenCalledExactlyOnceWith(pendingInput, expect.anything());
        }
    });

    it.each([
        { name: 'collectable Pending plain input uses the ordinary Action intent', mode: 'plain', kind: 'steer_if_active', waits: true, resting: false },
        { name: 'collectable Pending E2EE input uses the ordinary Action intent', mode: 'e2ee', kind: 'enqueue', waits: true, resting: false },
        { name: 'Steer now from another Session starts a resting Session without waiting', mode: 'plain', kind: 'steer_now', waits: false, resting: true },
        { name: 'collectable Pending never waits on Send now', mode: 'plain', kind: 'send_now', waits: false, resting: false },
    ] as const)('$name', async ({ mode, kind, waits, resting }) => {
        const { createSessionRecordFixture, createAccountEncryptionCurrentnessRequestFixture,
            createEncryptedSessionContentFixture } = await import('@/testkit/backends/sessionFixtures');
        const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
        const { SessionPendingEnqueueByMachineRequestV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1');
        const { sendSessionMessage } = await import('./sendSessionMessage');
        const sessionId = 'c111111111111111111111111';
        const sourceSessionId = 'c222222222222222222222222';
        const serverUrl = 'https://collectable-pending.test';
        const machineKey = new Uint8Array(32).fill(1);
        const credentials = { token: 'token', encryption: mode === 'e2ee'
            ? { type: 'dataKey' as const, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey, machineKey } : null };
        const session = createSessionRecordFixture({
            id: sessionId, active: !resting, share: null, latestTurnStatus: 'completed',
            ...(mode === 'e2ee' ? createEncryptedSessionContentFixture({ sessionId, machineKey,
                contentRoot: machineKey, keyMadeByAccount: false, metadata: { path: '/repo', machineId: 'machine-session' } })
                : { encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
                    ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo', machineId: 'machine-session' } } } }),
        });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) {
                return createAccountEncryptionCurrentnessRequestFixture(credentials)();
            }
            if (String(url).endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
            if (String(url) === `${serverUrl}/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
            throw new Error(`Unexpected Home read: ${String(url)}`);
        });
        const localId = 'collectable-pending-input';
        const admitOnMachine = vi.fn(async (request: unknown) => {
            SessionPendingEnqueueByMachineRequestV1Schema.parse(request);
            return { status: 'accepted' as const, localId };
        });
        const result = await runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
            credentials, idOrPrefix: sessionId, message: 'Session input', localId, wait: false, timeoutMs: 10_000,
            ...(resting ? { targetRunsHere: { stoppedByPerson: false } } : {}),
            requestedAction: { v: 1, kind }, executionAuthority: 'account_automation',
            inputAdmission: {
                request: { v: 1, producer: 'sessionAction',
                    sourceSession: { sourceSessionId, sourceTurnId: 'source-turn', via: 'action' }, permission: {} },
                provenance: { v: 1, kind: 'happierSession', sourceSessionId, via: 'action' },
            },
            machineAdmissionTransport: admitOnMachine,
        }));
        expect(result).toMatchObject({ ok: true, localId });
        const request = admitOnMachine.mock.calls[0]?.[0];
        expect(request).toMatchObject({
            requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: mode === 'e2ee' ? 'encrypted' : 'plain' },
            ...(resting ? { resumeWhenAvailable: true } : {}),
        });
        if (waits) expect(request).toHaveProperty('mayWait', true);
        else expect(request).not.toHaveProperty('mayWait');
    });

    it('admits causal Session input without an optional caller through its source Machine', async () => {
        const { createSessionRecordFixture, createAccountEncryptionCurrentnessFixture } = await import('@/testkit/backends/sessionFixtures');
        const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
        const { sendSessionMessage } = await import('./sendSessionMessage');
        const sessionId = 'c111111111111111111111111';
        const sourceSessionId = 'c222222222222222222222222';
        const serverUrl = 'https://causal-admission.test';
        const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), share: null,
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo', machineId: 'machine-session' } } } });
        // Home HTTP and authenticated Machine admission are the system boundaries.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            if (String(url) === `${serverUrl}/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
            if (String(url).endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
            throw new Error('Unexpected Home read');
        });
        const localId = 'causal-session-input';
        const result = await runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
            credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId,
            message: 'Session input', localId, wait: false, timeoutMs: 10_000, executionAuthority: 'present_user',
            inputAdmission: {
                request: { v: 1, producer: 'sessionAction',
                    sourceSession: { sourceSessionId, sourceTurnId: 'source-turn', via: 'action' }, permission: {} },
                provenance: { v: 1, kind: 'happierSession', sourceSessionId, via: 'action' },
            },
            machineAdmissionTransport: async () => ({ status: 'accepted', localId }),
        }));
        expect(result).toEqual(expect.objectContaining({ ok: true,
            admissionResult: expect.objectContaining({ status: 'accepted', localId }) }));
    });

    it('carries a protected Workflow binding through Machine admission without a Discussion destination', async () => {
        const { createSessionRecordFixture, createAccountEncryptionCurrentnessFixture } = await import('@/testkit/backends/sessionFixtures');
        const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
        const { deriveWorkflowSessionInputLocalIdV2 } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
        const { SessionPendingEnqueueByMachineRequestV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1');
        const { sendSessionMessage } = await import('./sendSessionMessage');
        const sessionId = 'c111111111111111111111111';
        const serverUrl = 'https://workflow-admission.test';
        const workflow = { purpose: 'invocation', runId: 'workflow-run', invocationRecordId: 'workflow-invocation' } as const;
        const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
        const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), share: null,
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo', machineId: 'machine-session' } } } });
        // Home HTTP and the authenticated Machine transport are the system boundaries.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            if (String(url) === `${serverUrl}/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
            if (String(url).endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
            throw new Error('Unexpected Home read');
        });
        let admittedReply: unknown;
        let admittedTiming: unknown;
        const result = await runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
            credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId,
            message: 'Workflow step', localId, wait: false, timeoutMs: 10_000,
            inputAdmission: { request: { v: 2, producer: 'workflow', caller: { kind: 'host' },
                workflow, permission: {}, replyIntent: { mode: 'wait' } },
                provenance: { v: 2, kind: 'workflow_invocation', runId: workflow.runId, invocationRecordId: workflow.invocationRecordId } },
            machineAdmissionTransport: async request => {
                admittedTiming = Reflect.get(request, 'usageTimingV1');
                admittedReply = SessionPendingEnqueueByMachineRequestV1Schema.parse(request).reply;
                return { status: 'accepted', localId };
            },
        }));
        expect(result).toMatchObject({ ok: true, admissionResult: { status: 'accepted', localId } });
        expect(admittedReply).toEqual({ mode: 'wait', workflow });
        expect(admittedTiming).toEqual({ v: 1, minMs: null, maxMs: null });
    });

    it('keeps a slow Pending acknowledgement within the caller admission budget', async () => {
        vi.doUnmock('@/api/session/pendingQueueV2Transport');
        const { createSessionRecordFixture, createAccountEncryptionCurrentnessFixture } = await import('@/testkit/backends/sessionFixtures');
        const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
        const { sendSessionMessage } = await import('./sendSessionMessage');
        const sessionId = 'c111111111111111111111111';
        const serverUrl = 'https://slow-admission.test';
        const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), share: null,
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo', machineId: 'machine-session' } } } });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            if (String(url) === `${serverUrl}/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
            throw new Error(`Unexpected Home read: ${String(url)}`);
        });
        let postStarted!: () => void;
        const started = new Promise<void>(resolve => { postStarted = resolve; });
        vi.spyOn(axios, 'post').mockImplementation((_url, _body, config) => new Promise((resolve, reject) => {
            const response = setTimeout(() => { clearTimeout(deadline); resolve({ status: 200, data: { didWrite: true } }); }, 35_000);
            const deadline = setTimeout(() => { clearTimeout(response); reject(new Error('HTTP admission timeout')); }, config?.timeout);
            postStarted();
        }));
        vi.useFakeTimers();
        try {
            const result = runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
                credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId,
                message: 'Retained original', localId: 'slow-original', wait: false, timeoutMs: 45_000,
            }));
            await started;
            await vi.advanceTimersByTimeAsync(35_000);
            expect(await result).toMatchObject({ ok: true, localId: 'slow-original', waited: false });
        } finally {
            vi.useRealTimers();
        }
    });
    it.each([false, true])('leaves a file review note for the next turn without resuming or materializing (active=%s)', async active => {
        vi.doUnmock('@/api/session/pendingQueueV2Transport');
        const { createSessionRecordFixture, createAccountEncryptionCurrentnessFixture } = await import('@/testkit/backends/sessionFixtures');
        const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
        const sessionId = 'c111111111111111111111111';
        const serverUrl = 'https://file-review-note.test';
        const session = createSessionRecordFixture({ id: sessionId, active, encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1, agentPresentation: { agentId: 'codex' } }),
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo', machineId: 'machine-session' } } }, share: null,
            latestTurnStatus: active ? 'in_progress' : 'completed',
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 });
        // Only Home HTTP is replaced: selector, encryption, receiver policy and Pending serialization remain real.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (String(url) === `${serverUrl}/v1/account/encryption/currentness`) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            if (String(url) === `${serverUrl}/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
            throw new Error(`Unexpected Home read: ${String(url)}`);
        });
        const writes: unknown[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
            expect(String(url)).toBe(`${serverUrl}/v1/features/authenticated`);
            return Response.json(FeaturesResponseSchema.parse({ features: {},
                capabilities: { session: { pendingInput: { protocolVersion: 5 } } } }));
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            expect(String(url)).toBe(`${serverUrl}/v2/sessions/${sessionId}/pending`);
            writes.push(body);
            return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
        });
        const { sendSessionMessage } = await import('./sendSessionMessage');
        const result = await runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
            credentials: { token: 'token', encryption: null },
            idOrPrefix: sessionId, message: 'You discarded 2 changes in src/app.ts', localId: 'file-review-note',
            messageMeta: { happier: { kind: 'file_review_note.v1', payload: { action: 'discard', paths: ['src/app.ts'], changeCount: 2 } } },
            informationDelivery: 'file_review_note',
            wait: false, timeoutMs: 10_000,
        }));
        expect(result).toMatchObject({ ok: true, localId: 'file-review-note', waited: false,
            receiverDelivery: { disposition: 'next_turn' } });
        expect(writes).toEqual([expect.objectContaining({ nextTurnNote: 'file_review_note.v1', requestedAction: { v: 1, kind: 'enqueue' } })]);
        const unsupported = await runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
            credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, message: 'Review facts',
            localId: 'unsupported-file-review-note', informationDelivery: 'file_review_note', wait: false, timeoutMs: 10_000,
            messageMeta: { happier: { kind: 'file_review_note.v1', payload: { action: 'discard', paths: ['src/app.ts'] } } },
            serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                capabilities: { session: { pendingInput: { protocolVersion: 2 } } } }) },
        }));
        expect(unsupported).toMatchObject({ ok: false, code: 'unsupported' });
        expect(writes).toHaveLength(1);
        const missing = await runWithServerHttpBaseUrl(serverUrl, () => sendSessionMessage({
            credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, message: 'Review facts',
            localId: 'missing-file-review-note', informationDelivery: 'file_review_note', wait: false, timeoutMs: 10_000,
            messageMeta: { happier: { kind: 'file_review_note.v1', payload: { action: 'discard', paths: ['src/app.ts'] } } },
            serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) },
        }));
        expect(missing).toMatchObject({ ok: false, code: 'unsupported' });
        expect(writes).toHaveLength(1);
    });

    beforeEach(() => {
        vi.doMock('@/api/session/pendingQueueV2Transport', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/api/session/pendingQueueV2Transport')>(),
            enqueuePendingQueueV2MessageViaHttp: vi.fn(async () => ({
                didWrite: true,
                terminal: false,
                suppressed: false,
            })),
        }));
    });
    afterEach(() => {
        vi.doUnmock('@/api/session/pendingQueueV2Transport');
        vi.doUnmock('./requestInactiveSessionResume');
        vi.resetModules();
        vi.clearAllMocks();
        vi.restoreAllMocks();
    });

    type SendWaitRowsOptions = Readonly<{
        limit100RowsByCall?: readonly (readonly unknown[])[];
        sessionSnapshot?: Record<string, unknown>;
        readResult?: boolean;
        inputObservation?: { kind: 'after_input'; timeoutMs: number };
        onInputMaterialized?: (acceptedAtMs: number) => Promise<void>;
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
        const fetchSessionById = vi.fn(async () => ({
            ...defaultSessionSnapshot,
            ...(options.sessionSnapshot ?? {}),
        }));
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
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

        const { sendSessionMessage, waitForSessionInputResult } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);

        const result = options.readResult ? await waitForSessionInputResult({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1', localId: 'local-user',
            ...(options.inputObservation ? { observation: options.inputObservation } : { timeoutMs: 50 }),
            ...(options.onInputMaterialized ? { onInputMaterialized: options.onInputMaterialized } : {}),
        }) : await sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: true,
            timeoutMs: 50,
            localId: 'local-user',
        });

        return {
            result,
            fetchEncryptedTranscriptPageAfterSeq,
            waitForIdleViaSocket,
        };
    }

    function rawLifecycle(type: string) {
        return {
            role: 'agent',
            content: {
                type: 'acp',
                data: { type, id: 'turn-1' },
            },
        };
    }

    it('starts an authored observation budget at the exact materialized host input timestamp', async () => {
        const accepted: number[] = [];
        const { result } = await sendAndWaitForRowsAfterCurrentUser([
            { role: 'agent', content: { type: 'text', text: 'own host turn' } }, rawLifecycle('task_complete'),
        ], {
            readResult: true, inputObservation: { kind: 'after_input', timeoutMs: 50 },
            onInputMaterialized: async (acceptedAtMs) => { accepted.push(acceptedAtMs); },
        });
        expect(accepted).toEqual([100]);
        expect(result).toMatchObject({ ok: true, result: { kind: 'final_text', text: 'own host turn' } });
    });

    it.each(['direct', 'published'] as const)('closes the current result scan at the next %s context-only host input', async (shape) => {
        const event = { type: 'worker-update', update: {
            v: 1, workerKind: 'execution_run', workerId: 'run-2', ownerState: 'succeeded',
            wake: 'finished', headline: 'Worker finished', result: 'Worker result', canInspect: true,
        } };
        const { result } = await sendAndWaitForRowsAfterCurrentUser([
            { role: 'agent', content: { type: 'text', text: 'First result' } },
            { role: 'agent', content: shape === 'direct' ? { type: 'event', data: event }
                : { type: 'acp', data: { type: 'event', data: event } } },
            { role: 'agent', content: { type: 'text', text: 'Second result' } },
            rawLifecycle('turn_failed'),
        ], { readResult: true });
        expect(result).toMatchObject({ ok: true, result: { kind: 'final_text', text: 'First result' } });
    });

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
                agentId: 'pi',
                data: { type: 'message', message },
            },
        };
    }

    function rawClaudeRuntimeIssueMessage(message: string) {
        return {
            role: 'agent',
            content: {
                type: 'acp',
                agentId: 'claude',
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

    it('omits a pending restart intent from an ordinary active prompt and carries the Mode and Agent options', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async (_params: unknown) => ({
            didWrite: true,
            terminal: false,
            suppressed: false,
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/api/session/pendingQueueV2Transport')>(),
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    encryptionMode: 'plain',
                    metadata: JSON.stringify({
                        flavor: 'claude',
                        sessionModeOverrideV1: { v: 1, updatedAt: 3, modeId: 'plan' },
                        sessionConfigOptionOverridesV1: { v: 1, updatedAt: 4, overrides: { effort: { updatedAt: 4, value: 'high' } } },
                        providerBindingV1: {
                            v: 1,
                            connectionId: 'pc_active',
                            contributionKey: null,
                            connectionRevision: 1,
                            model: { id: 'active-model', name: 'Active model' },
                            protocol: 'anthropic',
                            materialization: 'engineConfig',
                            compatibilityFingerprint: 'compatibility:v1:active',
                            bindingSecurityFingerprint: 'binding-security:v1:active',
                            displaySnapshot: {
                                providerName: 'Gateway',
                                connectionName: 'Active',
                                connectionRole: 'named',
                                connectionDisplayNameMode: 'custom',
                            },
                        },
                        modelSelectionIntentV1: {
                            v: 1,
                            updatedAt: 2,
                            selection: {
                                agentTargetKey: 'agent:happier.agent.claude/claude',
                                providerConnectionId: 'pc_pending',
                                modelId: 'pending-restart-model',
                            },
                        },
                    }),
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        await expect(sendSessionMessage({
            credentials: {
                token: 'token',
                encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            },
            idOrPrefix: 'sess-1',
            message: 'ordinary active prompt',
            wait: false,
            timeoutMs: 1_000,
            localId: 'local-active-with-pending-intent',
        })).resolves.toMatchObject({
            ok: true,
            sessionId: 'sess-1',
            localId: 'local-active-with-pending-intent',
            waited: false,
        });
        const enqueue = enqueuePendingQueueV2MessageViaHttp.mock.calls[0]?.[0] as {
            body?: { content?: { t?: string; v?: { meta?: Record<string, unknown> } } };
        };
        const messageMeta = enqueue.body?.content?.v?.meta;
        expect(messageMeta).not.toHaveProperty('model');
        expect(messageMeta).not.toHaveProperty('modelSelectionV1');
        expect(messageMeta).toMatchObject({
            sessionModeOverrideV1: { v: 1, updatedAt: 3, modeId: 'plan' },
            sessionConfigOptionOverridesV1: { v: 1, updatedAt: 4, overrides: { effort: { updatedAt: 4, value: 'high' } } },
        });
    }, 60_000);

    it('emits structured Provider selections through prompt custody without providerless fallback', async () => {
        const acceptedBodies = new Map<string, unknown>();
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async (params: Readonly<{
            body: Readonly<{ localId: string }>;
        }>) => {
            const existing = acceptedBodies.get(params.body.localId);
            if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(params.body)) {
                const error = new Error('idempotency conflict') as Error & {
                    response: { status: number; data: { code: string } };
                };
                error.response = { status: 400, data: { code: 'session_input_idempotency_conflict' } };
                throw error;
            }
            acceptedBodies.set(params.body.localId, params.body);
            return { didWrite: existing === undefined, terminal: false, suppressed: false };
        });
        vi.doMock('@/api/session/pendingQueueV2Transport', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/api/session/pendingQueueV2Transport')>(),
            enqueuePendingQueueV2MessageViaHttp,
        }));
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));
        vi.doMock('@/plugins/runtime/reload/runtimeLease', () => ({
            acquireAuthoritativePluginRuntimeRegistryLease: vi.fn(async () => ({
                registry: {
                    contributes: {
                        agentDefinitionsById: new Map([['claude', {
                            definition: {
                                ownedBackendIds: ['claude'],
                                providerRequirements: {
                                    acceptsProtocols: ['anthropic'],
                                    required: {},
                                    credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
                                    authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
                                    materialization: 'engineConfig',
                                    applyPolicy: 'live',
                                    supportsFreeformModelIds: true,
                                },
                            },
                        }]]),
                    },
                },
                release: vi.fn(async () => undefined),
            })),
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    encryptionMode: 'plain',
                    metadata: JSON.stringify({
                        flavor: 'claude',
                        modelSelectionIntentV1: {
                            v: 1,
                            updatedAt: 1,
                            selection: {
                                agentTargetKey: 'agent:happier.agent.claude/claude',
                                providerConnectionId: 'pc_work',
                                modelId: 'provider-old',
                            },
                        },
                    }),
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const firstResult = await sendSessionMessage({
            credentials: {
                token: 'token',
                encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: false,
            timeoutMs: 1_000,
            localId: 'local-provider-default',
            modelSelectionInput: {
                providerConnectionId: 'pc_work',
                modelId: 'default',
            },
        });
        expect(firstResult).toMatchObject({
            ok: true,
            sessionId: 'sess-1',
            localId: 'local-provider-default',
            waited: false,
        });

        const firstEnqueue = enqueuePendingQueueV2MessageViaHttp.mock.calls[0]?.[0] as {
            body?: { content?: { t?: string; v?: { meta?: Record<string, unknown> } } };
        };
        const firstMessageMeta = firstEnqueue.body?.content?.v?.meta;
        expect(firstMessageMeta).toEqual(expect.objectContaining({
            modelSelectionV1: expect.objectContaining({
                v: 1,
                ref: {
                    agentTargetKey: 'agent:happier.agent.claude/claude',
                    providerConnectionId: 'pc_work',
                    modelId: 'default',
                },
            }),
        }));
        expect(firstMessageMeta).not.toHaveProperty('model');

        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(2_000);
        await expect(sendSessionMessage({
            credentials: {
                token: 'token',
                encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: false,
            timeoutMs: 1_000,
            localId: 'local-provider-default',
            modelSelectionInput: {
                providerConnectionId: 'pc_work',
                modelId: 'default',
            },
        })).resolves.toMatchObject({ ok: true, localId: 'local-provider-default' });
        nowSpy.mockRestore();
        const retryEnqueue = enqueuePendingQueueV2MessageViaHttp.mock.calls[1]?.[0] as {
            body?: { content?: { t?: string; v?: { meta?: Record<string, unknown> } } };
        };
        expect(retryEnqueue.body?.content).toEqual(firstEnqueue.body?.content);

        await expect(sendSessionMessage({
            credentials: {
                token: 'token',
                encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            },
            idOrPrefix: 'sess-1',
            message: 'hello again',
            wait: false,
            timeoutMs: 1_000,
            localId: 'local-provider-switch',
            modelSelectionInput: {
                providerConnectionId: 'pc_other',
                modelId: 'other-model',
            },
        })).resolves.toMatchObject({
            ok: true,
            sessionId: 'sess-1',
            localId: 'local-provider-switch',
            waited: false,
        });
        const secondEnqueue = enqueuePendingQueueV2MessageViaHttp.mock.calls[2]?.[0] as {
            body?: { content?: { t?: string; v?: { meta?: Record<string, unknown> } } };
        };
        const secondMessageMeta = secondEnqueue.body?.content?.v?.meta;
        expect(secondMessageMeta).toEqual(expect.objectContaining({
            modelSelectionV1: expect.objectContaining({
                v: 1,
                ref: {
                    agentTargetKey: 'agent:happier.agent.claude/claude',
                    providerConnectionId: 'pc_other',
                    modelId: 'other-model',
                },
            }),
        }));
        expect(secondMessageMeta).not.toHaveProperty('model');
        await expect(sendSessionMessage({
            credentials: {
                token: 'token',
                encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            },
            idOrPrefix: 'sess-1',
            message: 'hello',
            wait: false,
            timeoutMs: 1_000,
            localId: 'local-provider-default',
            modelSelectionInput: {
                providerConnectionId: 'pc_other',
                modelId: 'other-model',
            },
        })).resolves.toMatchObject({
            ok: false,
            code: 'admission_rejected',
            admissionResult: { status: 'rejected', code: 'session_input_idempotency_conflict' },
        });
        expect(callSessionRpc).not.toHaveBeenCalled();
    }, 60_000);

    it('rejoins one exact E2EE execution-run send identity and conflicts on changed content or target', async () => {
        const acceptedByLocalId = new Map<string, unknown>();
        const enqueuePendingExecutionRunMessageViaHttp = vi.fn(async (params: Readonly<{
            recipient: unknown;
            body: Readonly<{ localId: string }>;
        }>) => {
            const requestIdentity = { recipient: params.recipient, body: params.body };
            const existing = acceptedByLocalId.get(params.body.localId);
            if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(requestIdentity)) {
                const error = new Error('idempotency conflict') as Error & {
                    response: { status: number; data: { code: string } };
                };
                error.response = { status: 400, data: { code: 'session_input_idempotency_conflict' } };
                throw error;
            }
            acceptedByLocalId.set(params.body.localId, requestIdentity);
            return { didWrite: existing === undefined, terminal: false, suppressed: false };
        });
        vi.doMock('@/api/session/pendingQueueV2Transport', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/api/session/pendingQueueV2Transport')>(),
            enqueuePendingExecutionRunMessageViaHttp,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-target',
                mode: 'e2ee',
                ctx: { encryptionKey: new Uint8Array(32).fill(3), encryptionVariant: 'dataKey' },
                accountEncryptionCurrentness: { mode: 'e2ee' },
                rawSession: {
                    id: 'sess-target',
                    active: true,
                    encryptionMode: 'e2ee',
                    machineId: 'machine-target',
                    metadata: '{}',
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const request = {
            credentials: {
                token: 'token',
                encryption: { type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(1) },
            },
            idOrPrefix: 'sess-target',
            message: 'continue',
            recipient: { kind: 'execution_run' as const, runId: 'run-a' },
            localId: 'target-retry-1',
            wait: false,
            timeoutMs: 1_000,
        };
        await expect(sendSessionMessage(request)).resolves.toMatchObject({ ok: true, localId: request.localId });
        await expect(sendSessionMessage(request)).resolves.toMatchObject({ ok: true, localId: request.localId });
        const firstContent = enqueuePendingExecutionRunMessageViaHttp.mock.calls[0]?.[0]?.body;
        const retryContent = enqueuePendingExecutionRunMessageViaHttp.mock.calls[1]?.[0]?.body;
        expect(retryContent).toEqual(firstContent);

        await expect(sendSessionMessage({ ...request, message: 'changed' })).resolves.toMatchObject({
            ok: false,
            admissionResult: { status: 'rejected', code: 'session_input_idempotency_conflict' },
        });
        await expect(sendSessionMessage({
            ...request,
            recipient: { kind: 'execution_run', runId: 'run-b' },
        })).resolves.toMatchObject({
            ok: false,
            admissionResult: { status: 'rejected', code: 'session_input_idempotency_conflict' },
        });
    }, 60_000);

    it('returns wait_failed when the current prompt delivery is blocked before transcript materialization', async () => {
        const readPendingQueueV2DeliveryStatusByLocalIdFromServer = vi.fn(async () => ({
            status: 'blocked' as const,
            reason: 'runtime_disposed_before_delivery' as const,
        }));
        const materializeNextPendingQueueV2MessageViaHttp = vi.fn(async () => undefined);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async (_params: Readonly<{ timeoutMs: number }>) => null);
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async () => []);
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: null,
            latestTurnStatus: 'in_progress',
            pendingCount: 1,
            pendingBlockedCount: 1,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp: vi.fn(async () => ({
                didWrite: true,
                terminal: false,
                suppressed: false,
            })),
            materializeNextPendingQueueV2MessageViaHttp,
            readPendingQueueV2DeliveryStatusByLocalIdFromServer,
        }));
        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: null,
                    latestTurnStatus: 'in_progress',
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
            localId: 'blocked-local',
        })).resolves.toMatchObject({
            ok: false,
            code: 'wait_failed',
            message: expect.stringContaining('runtime_disposed_before_delivery'),
            admissionResult: { status: 'rejected', code: 'session_input_target_unavailable' },
        });

        expect(waitForTranscriptEncryptedMessageByLocalId).toHaveBeenCalledWith(expect.objectContaining({
            timeoutMs: expect.any(Number),
        }));
        expect(waitForTranscriptEncryptedMessageByLocalId.mock.calls[0]?.[0]?.timeoutMs).toBeLessThanOrEqual(10_000);
        expect(readPendingQueueV2DeliveryStatusByLocalIdFromServer).toHaveBeenCalledWith(expect.objectContaining({
            token: 'token',
            sessionId: 'sess-1',
            localId: 'blocked-local',
        }));
        expect(waitForIdleViaSocket).not.toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).not.toHaveBeenCalled();
    });

    it('keeps wait-for-idle transcript bounded after materialized runtime RPC send', async () => {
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
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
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
            localId: 'continuation-local-id',
        })).resolves.toEqual(expect.objectContaining({
            ok: true,
            sessionId: 'sess-1',
            localId: 'continuation-local-id',
            waited: true,
        }));

        expect(callSessionRpc).not.toHaveBeenCalled();
        expect(waitForIdleViaSocket).toHaveBeenCalledWith(expect.objectContaining({
            initialTurnActivity: {
                pendingUserTurns: 1,
                activeTaskInFlight: false,
                turnInFlight: true,
            },
            preferProjectionUpdates: false,
        }));
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageLatest).not.toHaveBeenCalled();
    });

    it('settles from the current-turn projection when native assistant text completes before the wait socket subscribes', async () => {
        const userMessageRow = {
            id: 'msg-user',
            localId: 'local-user',
            seq: 4,
            createdAt: 100,
            updatedAt: 100,
            content: {
                t: 'plain' as const,
                v: { role: 'user', content: { type: 'text', text: 'respond quickly' } },
            },
        };
        const assistantMessageRow = {
            id: 'msg-agent',
            localId: null,
            seq: 5,
            createdAt: 101,
            updatedAt: 101,
            content: {
                t: 'plain' as const,
                v: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'agent',
                        data: { type: 'text', text: 'CODEX_FAST_READY' },
                    },
                },
            },
        };
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async () => [
            userMessageRow,
            assistantMessageRow,
        ]);
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => userMessageRow);
        let sessionSnapshotReadCount = 0;
        const fetchSessionById = vi.fn(async () => {
            sessionSnapshotReadCount += 1;
            return {
                id: 'sess-1',
                active: true,
                agentState: JSON.stringify({ controlledByUser: false, requests: {} }),
                latestTurnStatus: sessionSnapshotReadCount === 1 ? 'in_progress' : 'completed',
                latestTurnStatusObservedAt: sessionSnapshotReadCount === 1 ? 100 : 101,
                pendingPermissionRequestCount: 0,
                pendingUserActionRequestCount: 0,
            };
        });
        const waitForIdleViaSocket = vi.fn(async (request: Readonly<{
            recheckTurnActivity?: () => Promise<{
                pendingUserTurns: number;
                activeTaskInFlight: boolean;
                turnInFlight: boolean;
            }>;
        }>) => {
            const activity = await request.recheckTurnActivity?.();
            if (!activity || activity.turnInFlight) {
                throw new Error('timeout');
            }
            return { idle: true as const, observedAt: 102 };
        });

        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    metadata: '{}',
                    agentState: JSON.stringify({ controlledByUser: false, requests: {} }),
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 100,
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
            message: 'respond quickly',
            wait: true,
            timeoutMs: 1_000,
            localId: 'local-user',
        })).resolves.toMatchObject({
            ok: true,
            sessionId: 'sess-1',
            localId: 'local-user',
            waited: true,
        });
    });

    it('does not credit a terminal projection from the same millisecond without current-turn evidence', async () => {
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
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => userMessageRow);
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: null,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 100,
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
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
        })).resolves.toMatchObject({
            ok: false,
            code: 'timeout',
        });

        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalled();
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
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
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
        })).resolves.toMatchObject({
            ok: false,
            code: 'timeout',
        });

        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('reports waited success when a bare ready event follows agent progress for the current user turn', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([
                {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'codex',
                        data: {
                            type: 'tool-call',
                            callId: 'call-1',
                            name: 'Patch',
                            input: {},
                        },
                    },
                },
                {
                    role: 'agent',
                    content: {
                        type: 'event',
                        data: { type: 'ready' },
                    },
                },
            ]);

        expect(result).toMatchObject({
            ok: true,
            sessionId: 'sess-1',
            localId: 'local-user',
            waited: true,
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

        expect(result).toMatchObject({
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

        expect(result).toMatchObject({
            ok: false,
            code: 'wait_failed',
            message,
        });
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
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

    it('paginates --wait transcript scans until a later page contains the assistant completion proof', async () => {
        const userMessageRow = {
            id: 'msg-user',
            localId: 'local-user',
            seq: 7,
            createdAt: 100,
            updatedAt: 100,
            content: { t: 'plain' as const, v: { role: 'user' } },
        };
        const fillerRows = Array.from({ length: 99 }, (_, index) => ({
            id: `msg-filler-${index + 1}`,
            localId: null,
            seq: 8 + index,
            createdAt: 101 + index,
            updatedAt: 101 + index,
            content: {
                t: 'plain' as const,
                v: rawLifecycle('task_started'),
            },
        }));
        const completionRow = {
            id: 'msg-complete',
            localId: null,
            seq: 107,
            createdAt: 200,
            updatedAt: 200,
            content: {
                t: 'plain' as const,
                v: rawLifecycle('task_complete'),
            },
        };
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async (request: Readonly<{ afterSeq?: number; limit?: number }>) => {
            if (request.limit === 100) {
                if ((request.afterSeq ?? 0) <= 6) {
                    return [userMessageRow, ...fillerRows];
                }
                return [completionRow];
            }
            return [userMessageRow];
        });
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => userMessageRow);
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: null,
            latestTurnStatus: 'completed',
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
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
        })).resolves.toEqual(expect.objectContaining({
            ok: true,
            waited: true,
            sessionId: 'sess-1',
            localId: 'local-user',
        }));

        const limit100Calls = fetchEncryptedTranscriptPageAfterSeq.mock.calls
            .map(([request]) => request)
            .filter((request) => request.limit === 100);
        expect(limit100Calls).toEqual(expect.arrayContaining([
            expect.objectContaining({ afterSeq: 6, limit: 100 }),
            expect.objectContaining({ afterSeq: 106, limit: 100 }),
        ]));
        expect(waitForIdleViaSocket).toHaveBeenCalled();
    });

    it('paginates --wait transcript scans until a later page exposes a terminal failure marker', async () => {
        const userMessageRow = {
            id: 'msg-user',
            localId: 'local-user',
            seq: 7,
            createdAt: 100,
            updatedAt: 100,
            content: { t: 'plain' as const, v: { role: 'user' } },
        };
        const fillerRows = Array.from({ length: 99 }, (_, index) => ({
            id: `msg-filler-${index + 1}`,
            localId: null,
            seq: 8 + index,
            createdAt: 101 + index,
            updatedAt: 101 + index,
            content: {
                t: 'plain' as const,
                v: rawLifecycle('task_started'),
            },
        }));
        const failureRow = {
            id: 'msg-failed',
            localId: null,
            seq: 107,
            createdAt: 200,
            updatedAt: 200,
            content: {
                t: 'plain' as const,
                v: rawLifecycle('turn_failed'),
            },
        };
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async (request: Readonly<{ afterSeq?: number; limit?: number }>) => {
            if (request.limit === 100) {
                if ((request.afterSeq ?? 0) <= 6) {
                    return [userMessageRow, ...fillerRows];
                }
                return [failureRow];
            }
            return [userMessageRow];
        });
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => userMessageRow);
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: true,
            agentState: null,
            latestTurnStatus: 'completed',
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));
        const waitForIdleViaSocket = vi.fn(async () => ({ idle: true as const, observedAt: 456 }));

        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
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
        })).resolves.toMatchObject({
            ok: false,
            code: 'wait_failed',
            message: 'Current turn failed',
        });

        const limit100Calls = fetchEncryptedTranscriptPageAfterSeq.mock.calls
            .map(([request]) => request)
            .filter((request) => request.limit === 100);
        expect(limit100Calls).toEqual(expect.arrayContaining([
            expect.objectContaining({ afterSeq: 6, limit: 100 }),
            expect.objectContaining({ afterSeq: 106, limit: 100 }),
        ]));
        expect(waitForIdleViaSocket).toHaveBeenCalled();
    });

    it('returns wait_failed for a structured current-turn failure even when provider error prose is followed by task_complete', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser(
                [
                    rawAcpMessage('Error: PiRpcCommandResponseTimeoutError: Timed out waiting for Pi RPC response (get_state)'),
                    rawLifecycle('task_complete'),
                ],
                {
                    sessionSnapshot: {
                        latestTurnStatus: 'failed',
                        latestTurnStatusObservedAt: 101,
                        lastRuntimeIssue: {
                            v: 1,
                            scope: 'primary_session',
                            status: 'failed',
                            code: 'provider_turn_failed',
                            source: 'agent_session_error',
                            occurredAt: 101,
                            provider: 'pi',
                            sanitizedPreview: 'Provider session failed',
                        },
                    },
                },
            );

        expect(result).toMatchObject({
            ok: false,
            code: 'wait_failed',
            message: 'Current turn failed: Provider session failed',
        });
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).not.toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('returns wait_failed for runtime issue ACP messages even before a lifecycle marker materializes', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([
                rawClaudeRuntimeIssueMessage('Failed to authenticate. API Error: 401 Invalid authentication credentials'),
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

        expect(result).toMatchObject({
            ok: false,
            code: 'wait_failed',
            message: 'Current turn failed',
        });
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('returns wait_failed when runtime issue ACP messages appear during completion proof polling', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([], {
                limit100RowsByCall: [
                    [],
                    [
                        rawClaudeRuntimeIssueMessage('Failed to authenticate. API Error: 401 Invalid authentication credentials'),
                    ],
                ],
            });

        expect(result).toEqual(expect.objectContaining({
            ok: false,
            code: 'wait_failed',
        }));
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('prefers a later runtime issue over earlier ACP message completion proof in one polling window', async () => {
        const { result, fetchEncryptedTranscriptPageAfterSeq, waitForIdleViaSocket } =
            await sendAndWaitForRowsAfterCurrentUser([], {
                limit100RowsByCall: [
                    [],
                    [
                        rawAcpMessage('Failed to authenticate. API Error: 401 Invalid authentication credentials'),
                        rawClaudeRuntimeIssueMessage('claude turn failed: Failed to authenticate. API Error: 401 Invalid authentication credentials'),
                    ],
                ],
            });

        expect(result).toEqual(expect.objectContaining({
            ok: false,
            code: 'wait_failed',
        }));
        expect(waitForIdleViaSocket).toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
    });

    it('durably enqueues an inactive prompt before one user-authorized resume', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => ({
            didWrite: true,
            terminal: false,
            suppressed: false,
        }));
        const materializeNextPendingQueueV2MessageViaHttp = vi.fn(async () => ({ didMaterialize: true }));
        const requestInactiveSessionResume = vi.fn(async () => ({ ok: true as const }));

        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc: vi.fn(async (_params: unknown) => ({ ok: true })),
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
            materializeNextPendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./requestInactiveSessionResume', () => ({ requestInactiveSessionResume }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: false,
                    encryptionMode: 'plain',
                    path: '/repo',
                    machineId: 'machine-session',
                    seq: 41,
                    metadata: JSON.stringify({
                        machineId: 'machine-session',
                        path: '/repo',
                        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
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
        })).resolves.toMatchObject({ ok: true, sessionId: 'sess-1', localId: 'connected-service-continuation:test', waited: false });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledWith(expect.objectContaining({
            token: 'token',
            sessionId: 'sess-1',
            body: expect.objectContaining({
                localId: 'connected-service-continuation:test',
                requestedAction: { v: 1, kind: 'enqueue' },
                resumeWhenAvailable: true,
            }),
        }));
        expect(materializeNextPendingQueueV2MessageViaHttp).not.toHaveBeenCalled();
        expect(enqueuePendingQueueV2MessageViaHttp.mock.invocationCallOrder[0]).toBeLessThan(
            requestInactiveSessionResume.mock.invocationCallOrder[0],
        );
        expect(requestInactiveSessionResume).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'sess-1',
            localId: 'connected-service-continuation:test',
            rawSession: expect.objectContaining({ machineId: 'machine-session' }),
            metadata: expect.objectContaining({ machineId: 'machine-session' }),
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
        })).resolves.toMatchObject({ ok: true, sessionId: 'sess-1', localId: 'connected-service-continuation:pending-only', waited: false });
        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenLastCalledWith(expect.objectContaining({
            body: expect.objectContaining({
                localId: 'connected-service-continuation:pending-only',
                requestedAction: { v: 1, kind: 'enqueue' },
            }),
        }));
        expect(requestInactiveSessionResume).toHaveBeenCalledTimes(1);
    });

    it.each([
        { ranBy: 'an outside program', mark: {}, goesOn: false },
        { ranBy: 'a Happier runner', mark: { startedBy: 'daemon' }, goesOn: true },
    ])('takes a message for a stopped linked Session only when Happier ran it: $ranBy', async ({ mark, goesOn }) => {
        // Message admission and automatic resume are canonical seams: a
        // contributed Action or CLI caller must not enqueue Agent-visible input
        // for an externally linked Session before External Sessions takeover.
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => ({ didWrite: true, terminal: false, suppressed: false }));
        const requestInactiveSessionResume = vi.fn(async () => ({ ok: true as const }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
            materializeNextPendingQueueV2MessageViaHttp: vi.fn(),
        }));
        vi.doMock('./requestInactiveSessionResume', () => ({ requestInactiveSessionResume }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: false,
                    encryptionMode: 'plain',
                    path: '/repo',
                    machineId: 'machine-session',
                    seq: 41,
                    metadata: JSON.stringify({
                        machineId: 'machine-session',
                        path: '/repo',
                        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
                        ...mark,
                        externalSessionV1: {
                            v: 1,
                            agentId: 'claude',
                            machineId: 'machine-session',
                            remoteSessionId: 'vendor-session-1',
                            source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
                            linkedAtMs: 5,
                        },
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
            localId: 'contributed-action:test',
            wait: false,
            timeoutMs: 1,
        })).resolves.toMatchObject(goesOn ? { ok: true, sessionId: 'sess-1' } : { ok: false, code: 'takeover_required' });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledTimes(goesOn ? 1 : 0);
        expect(requestInactiveSessionResume).toHaveBeenCalledTimes(goesOn ? 1 : 0);
    });

    it('uses the layout-v1 owner envelope for inactive permission, model, and resume policy', async () => {
        const machineKey = new Uint8Array(32).fill(1);
        const ctx = { encryptionKey: new Uint8Array(32).fill(2), encryptionVariant: 'dataKey' as const };
        const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
            v: 1,
            workspace: {
                machineId: 'machine-layout1',
                path: '/layout1/repo',
                flavor: 'claude',
            },
            nativeSession: {
                runtimeDescriptorV1: {
                    v: 1,
                    agentId: 'claude',
                    agent: {},
                },
            },
            runtime: {
                permissionMode: 'safe-yolo',
                permissionModeUpdatedAt: 10,
                modelSelectionIntentV1: {
                    v: 1,
                    updatedAt: 11,
                    selection: {
                        agentTargetKey: 'agent:happier.agent.claude/claude',
                        providerConnectionId: null,
                        modelId: 'owner-model',
                    },
                },
            },
        });
        const ownerMetadataEnvelope = sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey },
            ownerMetadata,
            randomBytes: (length) => new Uint8Array(length).fill(7),
        });
        const enqueuePendingQueueV2MessageViaHttp = vi.fn<typeof import('@/api/session/pendingQueueV2Transport').enqueuePendingQueueV2MessageViaHttp>(async () => ({
            didWrite: true,
            terminal: false,
            suppressed: false,
        }));
        const requestInactiveSessionResume = vi.fn(async () => ({ ok: true as const }));

        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./requestInactiveSessionResume', () => ({ requestInactiveSessionResume }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-layout1',
                mode: 'e2ee',
                ctx,
                accountEncryptionCurrentness: { mode: 'e2ee' },
                rawSession: {
                    id: 'sess-layout1',
                    active: false,
                    encryptionMode: 'e2ee',
                    metadataLayoutVersion: 1,
                    metadata: encryptSessionPayload({ ctx, payload: {
                        v: 1,
                        summary: { text: 'Layout 1 session', updatedAt: 12 },
                        agentPresentation: { agentId: 'claude' },
                    } }),
                    ownerMetadata: ownerMetadataEnvelope,
                    machineId: 'machine-layout1',
                    seq: 41,
                    agentState: null,
                    latestTurnStatus: 'completed',
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        await expect(sendSessionMessage({
            credentials: {
                token: 'token',
                encryption: { type: 'dataKey', publicKey: machineKey, machineKey },
            },
            idOrPrefix: 'sess-layout1',
            message: 'continue from owner envelope',
            localId: 'layout1-owner-send',
            wait: false,
            timeoutMs: 1_000,
        })).resolves.toMatchObject({
            ok: true,
            sessionId: 'sess-layout1',
            localId: 'layout1-owner-send',
            waited: false,
        });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledTimes(1);
        const [pending] = enqueuePendingQueueV2MessageViaHttp.mock.calls[0]!;
        expect(openSessionStoredContent({ mode: 'e2ee', ctx, content: { t: 'encrypted', c: 'ciphertext' in pending.body ? pending.body.ciphertext : undefined } })).toMatchObject({
            meta: {
                permissionMode: 'safe-yolo',
                model: 'owner-model',
                modelSelectionV1: {
                    ref: {
                        agentTargetKey: 'agent:happier.agent.claude/claude',
                        providerConnectionId: null,
                        modelId: 'owner-model',
                    },
                },
            },
        });
        expect(requestInactiveSessionResume).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'sess-layout1',
            metadata: expect.objectContaining({
                machineId: 'machine-layout1',
                path: '/layout1/repo',
                permissionMode: 'safe-yolo',
                runtimeDescriptorV1: expect.objectContaining({
                    agentId: 'claude',
                }),
                modelSelectionIntentV1: expect.objectContaining({
                    selection: expect.objectContaining({ modelId: 'owner-model' }),
                }),
            }),
        }));
    });

    it('does not resume an inactive session when enqueue reports a terminal replay', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => ({
            didWrite: false,
            terminal: true as const,
            suppressed: false,
        }));
        const requestInactiveSessionResume = vi.fn(async () => ({ ok: true as const }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({ enqueuePendingQueueV2MessageViaHttp }));
        vi.doMock('./requestInactiveSessionResume', () => ({ requestInactiveSessionResume }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: false,
                    encryptionMode: 'plain',
                    machineId: 'machine-session',
                    path: '/repo',
                    metadata: JSON.stringify({ flavor: 'claude', machineId: 'machine-session', path: '/repo' }),
                },
            })),
        }));
        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);
        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: 'already-terminal',
            wait: false,
            timeoutMs: 1,
        })).resolves.toMatchObject({
            ok: true,
            sessionId: 'sess-1',
            localId: 'already-terminal',
            waited: false,
            terminal: true,
        });
        expect(requestInactiveSessionResume).not.toHaveBeenCalled();
    });

    it('enqueues an active prompt with explicit send-now intent and no direct runtime dispatch', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async (_input: Readonly<{
            body: Readonly<{
                ciphertext?: string;
                requestEqualityEvidenceV1?: unknown;
            }>;
        }>) => ({
            didWrite: true,
            terminal: false,
            suppressed: false,
        }));
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));

        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'e2ee',
                ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
                accountEncryptionCurrentness: { mode: 'e2ee' },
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
            pendingAdmissionMode: 'continuation_if_no_queued_user_input',
            requestedAction: { v: 1, kind: 'send_now' },
            wait: false,
            timeoutMs: 1,
        })).resolves.toMatchObject({
            ok: true,
            sessionId: 'sess-1',
            localId: 'connected-service-continuation:test',
            waited: false,
        });
        await sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: 'connected-service-continuation:test',
            pendingAdmissionMode: 'continuation_if_no_queued_user_input',
            requestedAction: { v: 1, kind: 'send_now' },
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
        const firstBody = enqueuePendingQueueV2MessageViaHttp.mock.calls[0]?.[0]?.body;
        const retryBody = enqueuePendingQueueV2MessageViaHttp.mock.calls[1]?.[0]?.body;
        expect(firstBody?.ciphertext).toBe(retryBody?.ciphertext);
        expect(firstBody).not.toHaveProperty('requestEqualityEvidenceV1');
        expect(retryBody).not.toHaveProperty('requestEqualityEvidenceV1');
        expect(callSessionRpc).not.toHaveBeenCalled();
    });

    it('fails closed for inactive --wait sends instead of reporting materialization as delivery', async () => {
        const materializeNextPendingQueueV2MessageViaHttp = vi.fn(async () => ({ didMaterialize: true }));
        const waitForTranscriptEncryptedMessageByLocalId = vi.fn(async () => ({ seq: 4 }));
        const fetchEncryptedTranscriptPageAfterSeq = vi.fn(async () => [
            {
                id: 'msg-user',
                localId: 'connected-service-continuation:test',
                seq: 4,
                createdAt: 4,
                updatedAt: 4,
                content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'continue' } } },
            },
        ]);
        const fetchEncryptedTranscriptPageLatest = vi.fn(async () => []);
        const fetchSessionById = vi.fn(async () => ({
            id: 'sess-1',
            active: false,
            agentState: null,
            latestTurnStatus: 'completed',
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
        }));
        const waitForIdleViaSocket = vi.fn(async () => {
            throw new Error('timeout');
        });
        const callSessionRpc = vi.fn(async (_params: unknown) => ({ ok: true }));

        serveTranscriptPages(fetchEncryptedTranscriptPageAfterSeq, fetchEncryptedTranscriptPageLatest);
        vi.doMock('@/session/transport/http/sessionsHttp', () => ({
            fetchSessionById,
            fetchSessionTurnsProjection: vi.fn(async () => null),
        }));
        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc,
        }));
        vi.doMock('@/session/transport/socket/sessionSocketAgentState', async (importOriginal) => ({
            ...await importOriginal<typeof import('@/session/transport/socket/sessionSocketAgentState')>(),
            waitForIdleViaSocket,
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp: vi.fn(async () => ({
                didWrite: true,
                terminal: false,
                suppressed: false,
            })),
            materializeNextPendingQueueV2MessageViaHttp,
        }));
        vi.doMock('@/api/session/transcriptMessageLookup', () => ({
            findTranscriptEncryptedMessageByLocalId: waitForTranscriptEncryptedMessageByLocalId,
            waitForTranscriptEncryptedMessageByLocalId,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: false,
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
            wait: true,
            timeoutMs: 1_000,
        })).resolves.toMatchObject({
            ok: false,
            code: 'unsupported',
            message: 'Inactive session has no recorded machine target',
        });

        expect(materializeNextPendingQueueV2MessageViaHttp).not.toHaveBeenCalled();
        expect(waitForTranscriptEncryptedMessageByLocalId).not.toHaveBeenCalled();
        expect(callSessionRpc).not.toHaveBeenCalled();
        expect(fetchEncryptedTranscriptPageAfterSeq).not.toHaveBeenCalled();
        expect(waitForIdleViaSocket).not.toHaveBeenCalled();
    });

    it('rejects an explicit blank Pending localId before enqueue instead of substituting one', async () => {
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => ({
            didWrite: true,
            terminal: false,
            suppressed: false,
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
                rawSession: {
                    id: 'sess-1',
                    active: true,
                    encryptionMode: 'plain',
                    metadata: '{}',
                },
            })),
        }));

        const { sendSessionMessage } = await import('./sendSessionMessage');
        const machineKey = new Uint8Array(32).fill(1);
        await expect(sendSessionMessage({
            credentials: { token: 'token', encryption: { type: 'dataKey', publicKey: machineKey, machineKey } },
            idOrPrefix: 'sess-1',
            message: 'continue',
            localId: ' \t ',
            wait: false,
            timeoutMs: 1,
        })).rejects.toThrow('Pending localId must not be blank');
        expect(enqueuePendingQueueV2MessageViaHttp).not.toHaveBeenCalled();
    });

    it('does not consult the removed runtime dispatch path for an active send', async () => {
        const materializeNextPendingQueueV2MessageViaHttp = vi.fn(async () => ({ didMaterialize: true }));
        const enqueuePendingQueueV2MessageViaHttp = vi.fn(async () => ({
            didWrite: true,
            terminal: false,
            suppressed: false,
        }));

        vi.doMock('@/session/transport/rpc/sessionRpc', () => ({
            callSessionRpc: vi.fn(async () => {
                throw new Error('Socket connect timeout');
            }),
        }));
        vi.doMock('@/api/session/pendingQueueV2Transport', () => ({
            enqueuePendingQueueV2MessageViaHttp,
            materializeNextPendingQueueV2MessageViaHttp,
        }));
        vi.doMock('./resolveSessionTransportContext', () => ({
            resolveSessionTransportContext: vi.fn(async () => ({
                ok: true,
                sessionId: 'sess-1',
                mode: 'plain',
                ctx: null,
                accountEncryptionCurrentness: { mode: 'plain' },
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
            localId: ' connected-service-continuation:test ',
            wait: false,
            timeoutMs: 1,
        })).resolves.toMatchObject({
            ok: true,
            sessionId: 'sess-1',
            localId: ' connected-service-continuation:test ',
            waited: false,
        });

        expect(enqueuePendingQueueV2MessageViaHttp).toHaveBeenCalledWith({
            token: 'token',
            sessionId: 'sess-1',
            timeoutMs: 1,
            body: expect.objectContaining({
                localId: ' connected-service-continuation:test ',
                messageRole: 'user',
                requestedAction: { v: 1, kind: 'steer_if_active' },
            }),
        });
        expect(materializeNextPendingQueueV2MessageViaHttp).not.toHaveBeenCalled();
    });
});
