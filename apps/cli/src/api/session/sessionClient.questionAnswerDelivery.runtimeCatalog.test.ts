import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { buildTrustedHostSessionInputAdmissionV1, FeaturesResponseSchema, PendingLocalIdSchema, SessionExecutionRunPendingEnqueueRequestV1Schema, SessionStoredMessageContentSchema, type SessionPendingEnqueueByMachineRequestV1, type SessionPendingExecutionRunEnqueueByMachineRequestV2 } from '@happier-dev/protocol';
import type { AgentState } from '@/api/types';
import { BasePermissionHandler } from '@/agent/permissions/BasePermissionHandler';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createNativeAgentCurrentSessionUiServices, createNativeAgentSessionServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createMockSession, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createScheduledSessionWakes } from '@/agent/runtime/session/contextOnly/scheduledSessionWakes';
import { ApiSessionClient } from './sessionClient';
import { buildPluginSessionInputAdmissionV1 } from '@/session/services/sessionInputAdmissionIdentity';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { getRandomBytes } from '@/api/encryption';
import type { StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { openSessionStoredContent, sealSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { settleSessionInputRequestV1, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { bindToHostedSessionScope, runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { writeDaemonState } from '@/persistence';
import * as processCustody from '@/subprocess/supervision/processCustody';
import { enableLocalSessionRpcCalls, registerLocalSessionTranscriptSecrets, resolveLocalSessionRpcRoute } from '@/session/transport/rpc/localSessionRpcChannel';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

// The Session's portable Home identity, distinct from the transport's local profile id.
const questionHomeIdentity = 'srv_question_home';
const accountPendingBodySchema = z.union([
    z.object({ localId: PendingLocalIdSchema, targetMachineId: z.string().optional(), ciphertext: z.string() }),
    z.object({ localId: PendingLocalIdSchema, targetMachineId: z.string().optional(), content: SessionStoredMessageContentSchema }),
]);

class QuestionHandler extends BasePermissionHandler { protected getLogPrefix() { return '[Question]'; } }

// HTTP/Socket.IO, authenticated Machine admission and persisted AgentState are the system boundaries.
vi.mock('axios');
vi.mock('socket.io-client', () => ({ io: () => createApiSessionSocketStub() }));
const clients: ApiSessionClient[] = [];
afterEach(async () => {
    await Promise.allSettled(clients.splice(0).map(client => client.close()));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('Session-owned question answer return', () => {
    it.each(['wait', 'continue'] as const)('delivers a persisted %s completion through the real S3 returned-information owner', async mode => {
        const sessionId = `c${'a'.repeat(24)}`;
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;
        const home = 'https://question-return-home.test';
        const cause = { requestRef: 'bob-input', requester: { serverId: questionHomeIdentity, accountId: 'bob' },
            persona: { serverId: questionHomeIdentity, sessionId }, origin: { kind: 'session',
                session: { serverId: questionHomeIdentity, sessionId }, messageId: 'bob-message' } };
        const sourceInputId = mode === 'wait' ? 'bob-input' : undefined;
        const originalMessage = { id: 'bob-message', localId: 'bob-input', seq: 7,
            sidechainId: null, createdAt: 1, updatedAt: 1, messageRole: 'user',
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'bob', sessionRelationship: 'sharedEditor' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Bob original' },
                meta: { actionRequestAttributionV1: { ...cause, requester: { serverId: questionHomeIdentity, accountId: 'forged' } } } } },
        };
        const pending: Array<SessionPendingEnqueueByMachineRequestV1 | SessionPendingExecutionRunEnqueueByMachineRequestV2> = [];
        vi.mocked(axios.get).mockImplementation(async url => {
            const path = new URL(String(url));
            if (path.pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId,
                latestTurnId: 'carol-turn', updatedAt: 4, turns: [
                    { turnId: 'turn', status: 'waiting', startedAt: 1, updatedAt: 2,
                        transcriptAnchors: sourceInputId ? { startUserMessageSeq: 1, userMessageSeqs: [1, 7] }
                            : { startUserMessageSeq: 7, userMessageSeqs: [7] } },
                    { turnId: 'carol-turn', status: 'in_progress', startedAt: 3, updatedAt: 4,
                        transcriptAnchors: { startUserMessageSeq: 9, userMessageSeqs: [9] } },
                ] } };
            if (path.pathname.endsWith('/messages/by-local-id/bob-input')) return { status: 200, data: { message: originalMessage } };
            if (path.pathname.endsWith('/messages')) {
                expect(sourceInputId).toBeUndefined();
                expect(path.searchParams.get('afterSeq')).toBe('6');
                expect(path.searchParams.has('beforeSeq')).toBe(false);
                return { status: 200, data: { messages: [originalMessage], hasMore: false } };
            }
            if (String(url).endsWith('/v1/account/encryption/currentness')) return {
                status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
            };
            if (/delivery-mutes$/u.test(String(url))) return { status: 200, data: { scopes: [] } };
            if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
                createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
                    metadata: JSON.stringify({ machineId: 'worker-machine', path: '/repo' }) }) } };
            return { status: 404, data: {} };
        });
        const socket = createApiSessionSocketStub();
        const client = new ApiSessionClient(token, createMockSession({ id: sessionId, encryptionMode: 'plain' }), {
            metadataAuthority: { kind: 'owner', credentials: { token, encryption: null } },
            durableMutationDeliveryInitiallyActive: false,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                capabilities: { serverIdentity: { serverIdentityId: questionHomeIdentity } } }) }),
            machineAdmissionTransport: async request => {
                expect(request.sessionId).toBe(sessionId);
                if ('operation' in request) throw new Error('Expected Pending enqueue');
                expect(request.targetMachineId).toBe('worker-machine');
                pending.push(request);
                return { status: 'accepted', localId: request.localId };
            },
            transport: { serverId: 'question-home', serverUrl: home, createSessionSocketTransport: () => ({
                socket: socket as never, transport: createSocketTransportAdapter(socket as never),
            }) },
        });
        clients.push(client);
        let state: AgentState = { requests: {}, completedRequests: {} };
        const store = new AgentStateRequestStore({ target: { scopeId: sessionId,
            readState: () => state, updateState: update => { state = update(state); },
            getResponseTargetDispatcher: () => client.getAgentStateResponseTargetDispatcher(),
        }, logPrefix: '[Question return]' });
        client.bindAgentStateRequestStore(store);
        await store.publishRequestAndWait({ requestId: 'question', toolName: 'custom-question',
            toolInput: { questions: [{ id: 'revision', question: 'Which revision?', selection: 'text' }] },
            kind: 'user_action', createdAt: 1,
            questionV1: { mode, lasting: false, ...(mode === 'continue' ? { assumption: 'Revision 2' } : {}) },
            currentHandler: { kind: 'person' },
            responseTarget: { kind: 'session_question_answer', sessionId, sourceTurnId: 'turn', ...(sourceInputId ? { sourceInputId } : {}) },
        });
        await runWithServerHttpBaseUrl('https://unrelated-home.test', () => store.completeRequest({
            requestId: 'question', status: 'approved', decision: 'approved',
            extraCompletedFields: { structuredAnswersV1: { revision: ['Revision 3, preserving commas'] },
                answeredBy: { kind: 'session', sessionId: 'manager' } },
        }));
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        expect(pending[0]).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { content: { text: expect.stringContaining('Revision 3, preserving commas') },
            meta: { happierInputRequestV1: { actionRequestAttributionV1: cause, returnedAnswer: { requestSessionId: sessionId, requestLocalId: 'question',
                outcome: 'answer', delivery: 'wake',
                senderSessionId: 'manager',
                answeredBy: { kind: 'happierSession', sourceSessionId: 'manager' } } } } } } });
        const returnedContent = pending[0]?.content;
        if (returnedContent?.t !== 'plain') throw new Error('Expected the plain Account answer envelope');
        expect(returnedContent.v).toMatchObject({ meta: {
            happierProvenanceV1: { kind: 'host', producer: 'sessionAction' },
        } });
        expect(pending[0]).not.toHaveProperty('reply');
        expect(returnedContent.v).not.toHaveProperty('meta.happierInputRequestV1.replyIntent');
        expect(returnedContent.v).not.toHaveProperty('meta.happierInputRequestV1.sourceSession');
        expect(vi.mocked(axios.get).mock.calls.some(([url]) => String(url).startsWith(`${home}/v2/sessions/${sessionId}`))).toBe(true);
        await vi.waitFor(() => expect(state.completedRequests?.question).not.toHaveProperty('responseTarget'));
    });

    it("keeps the guest as the answer's person when their finished work asks after the owner typed", async () => {
        const sessionId = `c${'d'.repeat(24)}`;
        const cause = { requestRef: 'bob-input', requester: { serverId: questionHomeIdentity, accountId: 'bob' },
            persona: { serverId: questionHomeIdentity, sessionId }, origin: null };
        vi.mocked(axios.get).mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            // No message started the turn that asks; the owner's message belongs to the turn before it.
            if (path.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, latestTurnId: 'by-itself', updatedAt: 4, turns: [
                { turnId: 'owner-turn', status: 'completed', startedAt: 1, updatedAt: 2, transcriptAnchors: { startUserMessageSeq: 9, userMessageSeqs: [9] } },
                { turnId: 'by-itself', status: 'in_progress', startedAt: 3, updatedAt: 4 }] } };
            if (path.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            if (path.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId,
                encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: 'worker-machine', path: '/repo' }) }) } };
            return { status: 404, data: {} };
        });
        const pending: Array<SessionPendingEnqueueByMachineRequestV1 | SessionPendingExecutionRunEnqueueByMachineRequestV2> = [];
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;
        const socket = createApiSessionSocketStub();
        const client = new ApiSessionClient(token, createMockSession({ id: sessionId, encryptionMode: 'plain' }), {
            metadataAuthority: { kind: 'owner', credentials: { token, encryption: null } }, durableMutationDeliveryInitiallyActive: false,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                capabilities: { serverIdentity: { serverIdentityId: questionHomeIdentity } } }) }),
            machineAdmissionTransport: async request => {
                if ('operation' in request) throw new Error('Expected Pending enqueue');
                pending.push(request);
                return { status: 'accepted', localId: request.localId };
            },
            transport: { serverId: 'question-home', serverUrl: 'https://question-return-home.test', createSessionSocketTransport: () => ({
                socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        clients.push(client);
        let state: AgentState = { requests: {}, completedRequests: {} };
        let store: AgentStateRequestStore | undefined;
        // Only the stored request state is held here; the question's owner and its delivery are the real ones.
        new QuestionHandler({ sessionId, rpcHandlerManager: client.rpcHandlerManager, getAgentStateSnapshot: () => state, getMetadataSnapshot: () => null,
            updateAgentState: (update: (current: AgentState) => AgentState) => { state = update(state); },
            updateAgentStateRequestSettlement: async (update: (current: AgentState) => AgentState) => { state = update(state); },
            getAgentStateResponseTargetDispatcher: () => client.getAgentStateResponseTargetDispatcher(),
            bindAgentStateRequestStore: (bound: AgentStateRequestStore) => { store = bound; client.bindAgentStateRequestStore(bound); } } as never);
        const raised = await client.rpcHandlerManager.invokeLocal('session.needs_you.raise', { type: 'decision', mode: 'continue', assumption: 'Revision 2',
            questions: [{ id: 'revision', type: 'text', prompt: 'Which revision?' }] }, { rpcContext: { sessionActionOrigin: { v: 1,
            caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default', requestId: 'question',
            sourceTurnId: 'by-itself', actionRequestAttributionV1: cause } } });
        expect(raised).toMatchObject({ ok: true, requestId: 'question' });
        await store!.completeRequest({ requestId: 'question', status: 'approved', decision: 'approved',
            extraCompletedFields: { structuredAnswersV1: { revision: ['Revision 3'] }, answeredBy: { kind: 'person', accountId: 'owner' } } });
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        expect(pending[0]).toMatchObject({ content: { t: 'plain', v: { meta: { happierInputRequestV1: { actionRequestAttributionV1: cause } } } } });
    });

    it.each([
        { name: 'keeps the guest whose finished work asked, although the owner typed last', stored: true, wrote: ['bob', 'owner'], person: 'bob' },
        { name: 'keeps the owner whose finished work asked, although a guest wrote', stored: true, asker: 'owner', wrote: ['owner', 'bob'], person: 'owner' },
        { name: 'limits a question from before to the guest who once wrote', stored: false, wrote: ['bob', 'owner', 'owner'], person: 'bob' },
        { name: 'leaves a question from before to the owner when nobody else ever wrote', stored: false, wrote: ['owner', 'owner'], person: undefined },
        { name: 'limits a question from before, asked in a turn of a message nobody typed, to the guest who wrote before it', stored: false,
            wrote: ['bob', 'another Session', 'owner'], startedBySeq: 2, person: 'bob' },
        { name: 'leaves a question from before to the owner whose message began its turn, although a guest wrote', stored: false,
            wrote: ['bob', 'owner'], startedBySeq: 2, person: 'owner' },
    ] as const)('answers the Agent\u2019s own question after its host was lost: $name', async row => {
        const sessionId = `c${'e'.repeat(24)}`;
        const cause = { requestRef: 'work', requester: { serverId: questionHomeIdentity, accountId: ('asker' in row ? row.asker : undefined) ?? 'bob' },
            persona: { serverId: questionHomeIdentity, sessionId }, origin: null };
        const messages = row.wrote.map((accountId, index) => ({ id: `message-${index}`, localId: `input-${index}`, seq: index + 1, sidechainId: null,
            createdAt: 1, updatedAt: 1, messageRole: 'user', inputAdmissionReceipt: accountId === 'another Session' ? { v: 1, issuer: 'authenticatedMachine' }
                : { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: accountId === 'owner' ? 'owner' : 'sharedEditor' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work on it.' }, ...(accountId === 'another Session'
                ? { meta: { happierProvenanceV1: { v: 1, kind: 'happierSession', sourceSessionId: `c${'f'.repeat(24)}`, via: 'action' } } } : {}) } } }));
        let state: AgentState = { requests: {}, completedRequests: {} };
        vi.mocked(axios.get).mockImplementation(async url => {
            const { pathname: path, searchParams } = new URL(String(url));
            // The turn that asked had no message, unless the row names one.
            if (path.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, latestTurnId: 'by-itself', updatedAt: 4, turns: [
                { turnId: 'by-itself', status: 'completed', startedAt: 3, updatedAt: 4,
                    ...('startedBySeq' in row ? { transcriptAnchors: { startUserMessageSeq: row.startedBySeq, userMessageSeqs: [row.startedBySeq] } } : {}) }] } };
            const afterSeq = searchParams.get('afterSeq');
            if (path.endsWith('/messages')) return { status: 200, data: { messages: afterSeq === null ? [...messages].reverse()
                : messages.filter(message => message.seq > Number(afterSeq)).slice(0, 1), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
            if (path.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            if (path.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId,
                encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: 'worker-machine', path: '/repo' }),
                agentState: JSON.stringify(state), agentStateVersion: 1 }) } };
            return { status: 404, data: {} };
        });
        const pending: Array<SessionPendingEnqueueByMachineRequestV1 | SessionPendingExecutionRunEnqueueByMachineRequestV2> = [];
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;
        // Each host has its own client and permission owner; only the stored request state outlives it.
        const startHost = () => {
            const socket = createApiSessionSocketStub();
            const client = new ApiSessionClient(token, createMockSession({ id: sessionId, encryptionMode: 'plain' }), {
                metadataAuthority: { kind: 'owner', credentials: { token, encryption: null } }, durableMutationDeliveryInitiallyActive: false,
                getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                    capabilities: { serverIdentity: { serverIdentityId: questionHomeIdentity } } }) }),
                machineAdmissionTransport: async request => {
                    if ('operation' in request) throw new Error('Expected Pending enqueue');
                    pending.push(request);
                    return { status: 'accepted', localId: request.localId };
                },
                transport: { serverId: 'question-home', serverUrl: 'https://question-return-home.test', createSessionSocketTransport: () => ({
                    socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
            });
            clients.push(client);
            const permissionHandler = new ProviderEnforcedPermissionHandler({ sessionId, rpcHandlerManager: client.rpcHandlerManager,
                getAgentStateSnapshot: () => state, getMetadataSnapshot: () => null,
                updateAgentState: (update: (current: AgentState) => AgentState) => { state = update(state); },
                updateAgentStateRequestSettlement: async (update: (current: AgentState) => AgentState) => { state = update(state); },
                getAgentStateResponseTargetDispatcher: () => client.getAgentStateResponseTargetDispatcher(),
                bindAgentStateRequestStore: (bound: AgentStateRequestStore) => client.bindAgentStateRequestStore(bound) } as never,
            { logPrefix: '[Lost host question]' });
            return { client, permissionHandler };
        };
        const asking = startHost();
        const params = { permissionHandler: asking.permissionHandler, pluginId: 'acme.plugin', contributionId: 'acme-agent', runtimeId: 'acme.agent/runtime',
            sessionId, occurrenceId: 'occurrence-1', immutableGenerationId: 'generation-1',
            sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'generation-1', installSource: 'npm' as const },
            isCurrent: () => true, signal: new AbortController().signal,
            readActiveTurnAdmissionWitness: () => ({ turnId: 'by-itself', inputId: 'continuation:by-itself', sourceInputId: null, userMessageSeq: null,
                userMessageSeqs: [], actionRequestAttributionV1: cause }) };
        void createNativeAgentSessionServices({ ...params, currentSessionUi: createNativeAgentCurrentSessionUiServices(params) }).interactions
            .askQuestions({ kind: 'questions', title: 'Release', questions: [{ id: 'revision', prompt: 'Which revision?', type: 'text', required: true }] })
            .catch(() => undefined);
        await vi.waitFor(() => expect(Object.keys(state.requests ?? {})).toHaveLength(1));
        const lost = structuredClone(state);
        const [id, question] = Object.entries(lost.requests!)[0]!;
        if (!row.stored) delete question.actionRequestAttributionV1;
        await asking.client.close();
        state = lost;

        const recovered = startHost();
        await recovered.client.rpcHandlerManager.handleRequest({ method: `${sessionId}:session.user_action.answer`,
            params: { id, approved: true, turnId: 'by-itself', answers: { revision: ['Revision 3'] } }, callerAuthority: 'present_user',
            authorization: { kind: 'session.permission.respond', sessionId, actor: { kind: 'accountUser', accountId: 'owner', relationship: 'owner' } },
        }, undefined, 'authenticated_home_socket');
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        const content = pending[0]!.content;
        if (content.t !== 'plain') throw new Error('Expected the plain Account answer envelope');
        expect((content.v as { meta: { happierInputRequestV1: { actionRequestAttributionV1?: { requester: { accountId: string } } } } })
            .meta.happierInputRequestV1.actionRequestAttributionV1?.requester.accountId).toBe(row.person);
    });

    it.each([
        { requester: 'bob', failure: 'receipt' }, { requester: null, failure: 'receipt' },
        { requester: 'bob', failure: 'original-read' },
    ] as const)('rejoins a complete person answer after host loss ($requester, $failure) with the same original cause', async ({ requester, failure }) => {
        const sessionId = `c${'b'.repeat(24)}`;
        const cause = { requestRef: 'original-delegated-input', requester: requester ? { serverId: questionHomeIdentity, accountId: requester } : null,
            persona: { serverId: questionHomeIdentity, sessionId: 'original-bot' }, origin: null };
        const original = buildPluginSessionInputAdmissionV1({ actionRequestAttributionV1: cause,
            caller: { kind: 'plugin', pluginId: 'example.bridge', contributionLocalId: 'messages' }, source: {
                sourceRef: 'original', sourceRevisionOrEpoch: '1', requestedPermissionCeiling: 'read-only', remoteApprovalMaxScope: 'request' } });
        const receipt = { v: 1 as const, issuer: 'authenticatedMachine' as const };
        const authority = settleSessionInputRequestV1({ request: original.request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt });
        const questions = Array.from({ length: 5 }, (_, index) => ({ id: `q${index}`, question: `Question ${index}?`, selection: 'text' }));
        const answers = Object.fromEntries(questions.map(question => [question.id, [`Answer ${question.id}, with punctuation`]]));
        let state: AgentState = { requests: {}, completedRequests: { question: {
            tool: 'AskUserQuestion', kind: 'user_action', arguments: { questions }, createdAt: 1, completedAt: 2,
            status: 'approved', decision: 'approved', questionV1: { mode: 'wait', lasting: false },
            structuredAnswersV1: answers, answeredBy: { kind: 'person', accountId: 'carol-answerer' },
            responseTarget: { kind: 'session_question_answer', sessionId, sourceTurnId: 'old-native-turn' },
        } } };
        const pending: Array<SessionPendingEnqueueByMachineRequestV1 | SessionPendingExecutionRunEnqueueByMachineRequestV2> = [];
        let refuseOriginalRead = failure === 'original-read';
        let refusedOriginalRead = false;
        vi.mocked(axios.get).mockImplementation(async url => {
            const path = new URL(String(url));
            if (path.pathname.endsWith('/turns') && refuseOriginalRead) {
                refuseOriginalRead = false;
                refusedOriginalRead = true;
                return { status: 503, data: {} };
            }
            if (path.pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 2,
                turns: [{ turnId: 'old-native-turn', status: 'waiting', startedAt: 1, updatedAt: 2,
                    transcriptAnchors: { userMessageSeqs: [4] } }] } };
            if (path.pathname.endsWith('/messages')) {
                // Nobody typed the original, so the last other person who wrote is asked for too.
                if (path.searchParams.get('role') !== 'user') expect(path.searchParams.get('afterSeq')).toBe('3');
                expect(path.searchParams.has('beforeSeq')).toBe(false);
                return { status: 200, data: { messages: [{ id: 'original-message', localId: 'worker-input', seq: 4,
                    sidechainId: null, createdAt: 1, updatedAt: 1, messageRole: 'user', inputAdmissionReceipt: receipt,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Original' },
                        meta: withSessionInputAuthorityV1({ happierProvenanceV1: original.provenance }, authority) } },
                }], hasMore: false } };
            }
            if (String(url).endsWith('/v1/account/encryption/currentness')) return {
                status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
            };
            if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
                createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
                    metadata: JSON.stringify({ machineId: 'worker-machine', path: '/repo' }),
                    agentState: JSON.stringify(state), agentStateVersion: 1 }) } };
            return { status: 404, data: {} };
        });
        const bindRecoveredClient = async (loseReceipt: boolean) => {
            const socket = createApiSessionSocketStub();
            const client = new ApiSessionClient('token', createMockSession({ id: sessionId, encryptionMode: 'plain' }), {
                metadataAuthority: { kind: 'owner', credentials: { token: 'token', encryption: null } },
                durableMutationDeliveryInitiallyActive: false,
                getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                    capabilities: { serverIdentity: { serverIdentityId: questionHomeIdentity } } }) }),
                machineAdmissionTransport: async request => {
                    if ('operation' in request) throw new Error('Expected Pending enqueue');
                    pending.push(request);
                    if (loseReceipt) throw new Error('Machine admission receipt lost');
                    return { status: 'accepted', localId: request.localId };
                },
                transport: { serverId: 'question-home', serverUrl: 'https://question-return-home.test',
                    createSessionSocketTransport: () => ({ socket: socket as never,
                        transport: createSocketTransportAdapter(socket as never) }) },
            });
            clients.push(client);
            // Exercise the actual HTTP snapshot opener before rebinding the persisted store view.
            await client.readOpenedSessionStateSnapshot({ agentStateVersion: 0, sharedMetadataVersion: 0 });
            const openedState = client.getAgentStateSnapshot();
            if (!openedState) throw new Error('Expected the persisted CLI request snapshot');
            state = structuredClone(openedState);
            const store = new AgentStateRequestStore({ target: { scopeId: sessionId,
                readState: () => state, updateState: update => { state = update(state); },
                getResponseTargetDispatcher: () => client.getAgentStateResponseTargetDispatcher(),
            }, logPrefix: '[Recovered question return]' });
            client.bindAgentStateRequestStore(store);
            return { client, store };
        };
        const first = await bindRecoveredClient(failure === 'receipt');
        await vi.waitFor(() => failure === 'original-read' ? expect(refusedOriginalRead).toBe(true) : expect(pending).toHaveLength(1));
        await first.client.close();
        if (failure === 'original-read') expect(pending).toHaveLength(0);
        expect(state.completedRequests?.question).toHaveProperty('responseTarget');
        // Only persisted state crosses host loss; no old native waiter survives.
        state = structuredClone(state);
        const recovered = await bindRecoveredClient(false);
        await vi.waitFor(() => expect(state.completedRequests?.question).not.toHaveProperty('responseTarget'));
        expect(pending).toHaveLength(failure === 'original-read' ? 1 : 2);
        // This AgentState row predates occurrence-based IDs and the old input may already be admitted.
        expect(pending.map(request => request.localId)).toEqual(Array(pending.length).fill('question-reply-v1:hr-95pAJB59b4KXrrMVzdkZJs_h1cyTe5EyRUGI2asI'));
        for (const attempt of pending) expect(attempt.content).toMatchObject({ t: 'plain', v: { meta: {
            happierInputRequestV1: { actionRequestAttributionV1: cause },
        } } });
        const content = pending.at(-1)?.content;
        if (content?.t !== 'plain') throw new Error('Expected the plain Account answer envelope');
        const { content: { text: answerText } } = z.object({
            content: z.object({ text: z.string() }),
        }).parse(content.v);
        expect(JSON.parse(answerText)).toEqual({ requestId: 'question',
            question: { questions }, context: { mode: 'wait', lasting: false }, answers,
            reportsOccurrence: { kind: 'question_answer', requestId: 'question', createdAt: 1 } });
        expect(content.v).not.toHaveProperty('meta.happierInputRequestV1.returnedAnswer.senderSessionId');
        expect(content.v).toMatchObject({ meta: { happierInputRequestV1: { returnedAnswer: {
            answeredBy: { v: 1, kind: 'happierApp', actor: { kind: 'person', accountId: 'carol-answerer' } },
        } } } });
        expect(content.v).not.toHaveProperty('meta.happierInputRequestV1.sourceSession');
        expect(pending.at(-1)).not.toHaveProperty('reply');
        recovered.store.replayCompletedResponseTargets();
        expect(pending).toHaveLength(failure === 'original-read' ? 1 : 2);
    });

    describe('of a guest on somebody else’s computer', () => {
        const sessionId = `c${'g'.repeat(24)}`;
        const home = 'https://guest-question-home.test';
        const token = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
        const [guestSignIn, computerToken, computerId] = [token('bob'), token('ana'), 'anas-computer'];
        const sessionKey = new Uint8Array(32).fill(23);
        const encryption = { type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2) };
        const contentRoot = new Uint8Array(32).fill(3);

        /**
         * Bob's Session runs on Ana's computer with the sign-in he lent. A plain guest's runner connects with it. An encrypted
         * guest's runner connects as the computer, and holds this Session's key and none of his Account keys.
         */
        function openGuestHome(mode: 'plain' | 'e2ee', options: { omitMachine?: boolean; wake?: 'active' | 'withdrawn' } = {}) {
            let missNextSessionRead = false;
            const crypto = mode === 'plain' ? { mode, ctx: null }
                : { mode, ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' as const } };
            const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: mode === 'e2ee' ? 1 : null }),
                credentials: { token: guestSignIn, encryption: mode === 'plain' ? null : { ...encryption, contentRoot } }, accountEncryptionMode: mode,
                metadata: createTestMetadata({ path: '/bobs/private', ...(!options.omitMachine ? { machineId: computerId } : {}) }), agentState: null,
                ...(mode === 'plain' ? { storedContentMode: 'plain' } : { storedContentMode: 'e2ee', encryptionKey: sessionKey, encryptionVariant: 'dataKey' }) });
            const original = { id: 'bob-message', localId: 'bob-input', seq: 7, sidechainId: null, createdAt: 1, updatedAt: 1, messageRole: 'user',
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'bob', sessionRelationship: 'owner' },
                content: sealSessionStoredContent({ ...crypto, payload: { role: 'user', content: { type: 'text', text: 'Buy fruit' }, meta: {} } }) };
            const reads: Array<Readonly<{ path: string; authorization: unknown }>> = [];
            vi.mocked(axios.get).mockImplementation(async (url, config) => {
                const { origin, pathname } = new URL(String(url));
                expect(origin).toBe(home);
                reads.push({ path: pathname, authorization: config?.headers?.Authorization });
                if (options.wake && (pathname === `/v2/sessions/${sessionId}`
                    || pathname === '/v1/account/encryption/currentness')) {
                    expect(config?.headers?.Authorization).toBe(`Bearer ${guestSignIn}`);
                    if (options.wake === 'withdrawn') {
                        throw Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
                    }
                }
                if (pathname.endsWith('/messages/by-local-id/bob-input')) return { status: 200, data: { message: original } };
                if (pathname.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
                if (pathname.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
                if (pathname === '/v1/auth/ping') return { status: 200, data: {} };
                if (pathname === `/v2/sessions/${sessionId}` && missNextSessionRead) {
                    missNextSessionRead = false;
                    throw new SavedHttpHomeUnavailableError({ status: 'server_unreachable' });
                }
                if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
                    id: sessionId, encryptionMode: mode, active: true, metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext,
                    ownerMetadata: fields.ownerMetadata, share: null, dataEncryptionKey: mode === 'plain' || options.wake ? null : Buffer.from(sealOwnResourceDataKeyEnvelopeV1({
                        purpose: 'session', dataKey: sessionKey, contentRoot, randomBytes: getRandomBytes })).toString('base64') }) } };
                return { status: 404, data: {} };
            });
            const credentials: StoredCredentials = { token: guestSignIn, encryption: mode === 'plain' ? null : encryption,
                requesterSessionCredentialScope: { serverId: 'guest-home', serverHttpBaseUrl: home, requesterSession: { sessionId,
                    attribution: { accountId: 'bob', serverId: 'guest-home', machineId: computerId, installationId: 'anas-installation' } } } };
            const sent: Array<
                SessionPendingEnqueueByMachineRequestV1
                | (Omit<SessionPendingExecutionRunEnqueueByMachineRequestV2, 'requestedAction'>
                    & Pick<ReturnType<typeof SessionExecutionRunPendingEnqueueRequestV1Schema.parse>, 'requestedAction'>)
            > = [];
            const accountPending: Array<{ localId: string; content: unknown; targetMachineId?: string }> = [];
            vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
                if (options.wake) {
                    expect(String(url)).toBe(`${home}/v2/sessions/${sessionId}/pending`);
                    expect(config?.headers?.Authorization).toBe(`Bearer ${guestSignIn}`);
                    expect(body).toMatchObject({ automatedInput: true, requestedAction: { v: 1, kind: 'enqueue' } });
                    const pending = accountPendingBodySchema.parse(body);
                    accountPending.push({
                        localId: pending.localId,
                        content: 'ciphertext' in pending ? { t: 'encrypted', c: pending.ciphertext } : pending.content,
                        targetMachineId: pending.targetMachineId,
                    });
                    return { status: 200, data: { didWrite: true, message: { localId: pending.localId } } };
                }
                expect(String(url)).toBe(`${home}/v2/sessions/${sessionId}/execution-runs/guest-kept-run/pending`);
                expect(config?.headers?.Authorization).toBe(`Bearer ${guestSignIn}`);
                const pending = SessionExecutionRunPendingEnqueueRequestV1Schema.parse(body);
                if (!pending.targetMachineId) throw new Error('Expected a Machine target for the guest Run');
                sent.push({ v: 2, sessionId, recipient: { kind: 'execution_run', runId: 'guest-kept-run' },
                    localId: pending.localId, targetMachineId: pending.targetMachineId, content: pending.content,
                    requestedAction: pending.requestedAction });
                return { status: 200, data: { didWrite: true, message: { localId: pending.localId } } };
            });
            let state: AgentState = { requests: {}, completedRequests: {} };
            const startRunner = async (runner: Readonly<{ signIn: boolean; homeAnswers?: boolean; ownComputer?: string }>) => {
                const ownsSession = mode === 'plain' || runner.ownComputer !== undefined;
                const socket = createApiSessionSocketStub();
                const client = new ApiSessionClient(ownsSession ? guestSignIn : computerToken, createMockSession({ id: sessionId, metadataLayoutVersion: 1, encryptionMode: mode,
                    ...(mode === 'plain' ? {} : { encryptionKey: sessionKey, encryptionVariant: 'dataKey' }) }), {
                    ...(ownsSession ? { metadataAuthority: { kind: 'owner' as const, credentials: runner.ownComputer === undefined ? credentials
                        : { token: guestSignIn, encryption: { ...encryption, contentRoot } } } }
                        : { metadataAuthority: { kind: 'shared_editor' as const }, runtimePrincipalAccountId: 'bob',
                            ...(runner.signIn ? { runtimePrincipalCredentials: credentials } : {}) }),
                    localMachineId: runner.ownComputer ?? computerId, durableMutationDeliveryInitiallyActive: false,
                    getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                        capabilities: { serverIdentity: { serverIdentityId: questionHomeIdentity } } }) }),
                    machineAdmissionTransport: async request => {
                        if ('operation' in request) throw new Error('Expected Pending enqueue');
                        sent.push(request);
                        if (runner.homeAnswers === false) throw new Error('Home is away');
                        return { status: 'accepted', localId: request.localId };
                    },
                    transport: { serverId: 'guest-home', serverUrl: home,
                        ...(ownsSession ? {} : { sessionDetailProof: { 'x-happier-session-detail-proof': 'signed' } }),
                        createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
                });
                clients.push(client);
                const store = new AgentStateRequestStore({ target: { scopeId: sessionId,
                    readState: () => state, updateState: update => { state = update(state); },
                    getResponseTargetDispatcher: () => client.getAgentStateResponseTargetDispatcher(),
                }, logPrefix: '[Guest question]' });
                client.bindAgentStateRequestStore(store);
                return { client, store };
            };
            const answer = async (store: AgentStateRequestStore) => {
                await store.publishRequestAndWait({ requestId: 'question', toolName: 'custom-question', kind: 'user_action', createdAt: 1,
                    toolInput: { questions: [{ id: 'fruit', question: 'Which fruit?', selection: 'text' }] },
                    questionV1: { mode: 'continue', lasting: false, assumption: 'Apple' }, currentHandler: { kind: 'person' },
                    responseTarget: { kind: 'session_question_answer', sessionId, sourceTurnId: 'turn', sourceInputId: 'bob-input' } });
                await store.completeRequest({ requestId: 'question', status: 'approved', decision: 'approved',
                    extraCompletedFields: { structuredAnswersV1: { fruit: ['Pear'] }, answeredBy: { kind: 'person', accountId: 'bob' } } });
            };
            return { startRunner, answer, reads, sent, accountPending, open: (content: unknown) => openSessionStoredContent({ ...crypto, content: content as never }),
                state: () => state, restart: () => { state = structuredClone(state); }, missNextSessionRead: () => { missNextSessionRead = true; } };
        }

        it.each([
            { case: 'steady Home', omitMachine: false, missFirstRead: false },
            { case: 'steady Home without a Machine in the Session detail', omitMachine: true, missFirstRead: false },
            { case: 'saved Home briefly unreachable', omitMachine: false, missFirstRead: true },
        ])('admits a scheduled wake into an active encrypted owner Session ($case)', async ({ omitMachine, missFirstRead }) => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {},
                capabilities: { serverIdentity: { serverIdentityId: questionHomeIdentity } } }), { status: 200,
                headers: { 'content-type': 'application/json' } })));
            const owner = openGuestHome('e2ee', { omitMachine });
            const { client } = await owner.startRunner({ signIn: false, ownComputer: computerId });
            const homeDir = await mkdtemp(join(tmpdir(), 'happier-owner-scheduled-wake-'));
            const timestamp = Date.now();
            try {
                const readEpoch = () => client.getEphemeralStreamConnectionEpoch();
                await vi.waitFor(() => expect(readEpoch()).toBeGreaterThan(0));
                const errors = vi.fn();
                const wakes = createScheduledSessionWakes({ homeDir, deviceKeyFile: join(homeDir, 'device-key.json'),
                    home, accountId: 'bob', sessionId, connection: { readEpoch, subscribe: listener =>
                        client.subscribeToSessionConnectionState(state => { if (state.phase === 'online') listener(); }) },
                    onError: errors, onRefusal: async () => {} });
                vi.setSystemTime(timestamp);
                await wakes.control({ actionId: 'session.wake.schedule', sessionId, requestId: 'one-wake', input: { inMinutes: 1 } });
                vi.setSystemTime(timestamp + 60_000);
                const signal = new AbortController().signal;
                await expect(wakes.waitForDue(signal)).resolves.toBe(true);
                const results: Awaited<ReturnType<typeof client.enqueueSessionUserMessageWithDisposition>>[] = [];
                const attempts: string[] = [];
                const admit: Parameters<typeof wakes.flushDue>[0] = async input => {
                    attempts.push(input.localId);
                    const result = await client.enqueueSessionUserMessageWithDisposition(input);
                    results.push(result);
                    return result;
                };
                if (missFirstRead) {
                    const onlineEpoch = readEpoch();
                    owner.missNextSessionRead();
                    await wakes.flushDue(admit, signal);
                    expect(errors).toHaveBeenCalledWith(expect.any(SavedHttpHomeUnavailableError));
                    expect(owner.sent).toEqual([]);
                    await vi.waitFor(() => expect(readEpoch()).toBeGreaterThan(onlineEpoch));
                    await expect(wakes.waitForDue(signal)).resolves.toBe(true);
                }
                await wakes.flushDue(admit, signal);
                await wakes.flushDue(admit, signal);
                expect(attempts).toEqual(missFirstRead ? [attempts[0], attempts[0]] : [attempts[0]]);
                expect(results).toEqual([{ status: 'accepted', localId: expect.stringMatching(/^scheduled-session-wake:/u) }]);
                expect(owner.sent).toHaveLength(1);
                expect(owner.sent[0]).toMatchObject({ v: 1, targetMachineId: computerId, content: { t: 'encrypted' } });
                expect(owner.open(owner.sent[0]!.content)).toMatchObject({ content: { text: expect.stringContaining('one-wake') } });
                await expect(wakes.control({ actionId: 'session.wake.list', sessionId, input: {} })).resolves.toEqual({ wakes: [] });
            } finally {
                vi.useRealTimers();
                await rm(homeDir, { recursive: true, force: true });
            }
        });

        it.each([
            { mode: 'e2ee', signIn: 'active' }, { mode: 'plain', signIn: 'active' },
            { mode: 'e2ee', signIn: 'withdrawn' }, { mode: 'e2ee', signIn: 'missing' },
        ] as const)('uses the Full guest’s own Home admission for a due wake ($mode, $signIn)', async ({ mode, signIn }) => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {},
                capabilities: { serverIdentity: { serverIdentityId: questionHomeIdentity } } }), { status: 200,
                headers: { 'content-type': 'application/json' } })));
            const guest = openGuestHome(mode, { wake: signIn === 'withdrawn' ? 'withdrawn' : 'active' });
            const { client } = await guest.startRunner({ signIn: signIn !== 'missing' });
            const homeDir = await mkdtemp(join(tmpdir(), 'happier-guest-scheduled-wake-'));
            const readEpoch = () => client.getEphemeralStreamConnectionEpoch();
            try {
                await vi.waitFor(() => expect(readEpoch()).toBeGreaterThan(0));
                const errors = vi.fn();
                const refusals = vi.fn(async () => {});
                const wakes = createScheduledSessionWakes({ homeDir, deviceKeyFile: join(homeDir, 'device-key.json'),
                    home, accountId: 'bob', sessionId, connection: { readEpoch, subscribe: listener =>
                        client.subscribeToSessionConnectionState(state => { if (state.phase === 'online') listener(); }) },
                    onError: errors, onRefusal: refusals });
                const timestamp = Date.now();
                vi.setSystemTime(timestamp);
                await wakes.control({ actionId: 'session.wake.schedule', sessionId, requestId: 'guest-wake', input: { inMinutes: 1 } });
                vi.setSystemTime(timestamp + 60_000);
                const signal = new AbortController().signal;
                await expect(wakes.waitForDue(signal)).resolves.toBe(true);
                const admit: Parameters<typeof wakes.flushDue>[0] = input => client.enqueueSessionUserMessageWithDisposition(input);
                await wakes.flushDue(admit, signal);
                const pendingWakes = await wakes.control({ actionId: 'session.wake.list', sessionId, input: {} });
                expect(guest.sent).toEqual([]);
                expect(refusals).not.toHaveBeenCalled();
                if (signIn !== 'active') {
                    expect(errors).toHaveBeenCalledOnce();
                    expect(guest.accountPending).toEqual([]);
                    expect(pendingWakes).toMatchObject({ wakes: [expect.objectContaining({ wakeId: 'guest-wake' })] });
                    return;
                }
                expect(errors).not.toHaveBeenCalled();
                expect(pendingWakes).toEqual({ wakes: [] });
                await wakes.flushDue(admit, signal);
                expect(guest.accountPending).toEqual([expect.objectContaining({
                    localId: expect.stringMatching(/^scheduled-session-wake:/u),
                    targetMachineId: computerId,
                    content: expect.objectContaining({ t: mode === 'plain' ? 'plain' : 'encrypted' }),
                })]);
                expect(guest.open(guest.accountPending[0]!.content)).toMatchObject({
                    content: { text: expect.stringContaining('guest-wake') },
                });
            } finally {
                vi.useRealTimers();
                await rm(homeDir, { recursive: true, force: true });
            }
        });

        it.each([
            { mode: 'e2ee', signIn: true }, { mode: 'plain', signIn: true }, { mode: 'e2ee', signIn: false },
        ] as const)('admits the first kept Run message with the Session person’s sign-in ($mode, $signIn)', async ({ mode, signIn }) => {
            const guest = openGuestHome(mode);
            const { client } = await guest.startRunner({ signIn });
            const submitted = await client.enqueueSessionUserMessageWithDisposition({
                localId: 'run-first-input', text: 'Start on the guest’s provider',
                recipient: { kind: 'execution_run', runId: 'guest-kept-run' }, startsExecutionRun: true,
                requestedAction: { v: 1, kind: 'enqueue' },
            });
            if (!signIn) {
                expect(submitted).toMatchObject({ status: 'rejected', code: 'session_input_unauthorized' });
                expect(guest.sent).toEqual([]);
                return;
            }
            expect(submitted).toMatchObject({ status: 'accepted', localId: 'run-first-input' });
            expect(guest.sent).toHaveLength(1);
            expect(guest.sent[0]).toMatchObject({ sessionId, targetMachineId: computerId,
                recipient: { kind: 'execution_run', runId: 'guest-kept-run' }, content: { t: mode === 'plain' ? 'plain' : 'encrypted' } });
            expect(guest.open(guest.sent[0]!.content)).toMatchObject({ content: { text: 'Start on the guest’s provider' } });
            expect(guest.reads.every(({ authorization }) => authorization === `Bearer ${guestSignIn}`)).toBe(true);
        });

        it.each([
            { mode: 'e2ee', signIn: true }, { mode: 'plain', signIn: true }, { mode: 'e2ee', signIn: false },
        ] as const)("admits a helper's return to the guest's Run with their own sign-in ($mode, $signIn)", async ({ mode, signIn }) => {
            const guest = openGuestHome(mode);
            const { client } = await guest.startRunner({ signIn });
            const admission = buildTrustedHostSessionInputAdmissionV1(null);
            const startedWork = { kind: 'execution_run' as const, sessionId, runId: 'guest-helper-run', localId: 'helper-return' };
            const submitted = client.enqueueSessionUserMessageWithDisposition({
                localId: 'helper-return', text: 'The helper finished.',
                recipient: { kind: 'execution_run', runId: 'guest-lead-run' }, requestedAction: { v: 1, kind: 'enqueue' },
                inputAdmission: { ...admission, request: { ...admission.request, returnedAnswer: { startedWork, outcome: 'answer', delivery: 'wake' } } },
            });
            if (!signIn) {
                await expect(submitted).rejects.toThrow();
                expect(guest.sent).toEqual([]);
                return;
            }
            await expect(submitted).resolves.toMatchObject({ status: 'accepted', localId: 'helper-return' });
            expect(guest.sent).toEqual([expect.objectContaining({ v: 2, sessionId, targetMachineId: computerId, startedWorkReturn: startedWork,
                recipient: { kind: 'execution_run', runId: 'guest-lead-run' }, content: expect.objectContaining({ t: mode === 'plain' ? 'plain' : 'encrypted' }) })]);
            expect(guest.open(guest.sent[0]!.content)).toMatchObject({ content: { text: 'The helper finished.' } });
            expect(guest.reads.every(({ authorization }) => authorization === `Bearer ${guestSignIn}`)).toBe(true);
        });

        it.each([
            { mode: 'e2ee', runner: 'running' }, { mode: 'plain', runner: 'running' },
            { mode: 'e2ee', runner: 'restarted' }, { mode: 'plain', runner: 'restarted' },
        ] as const)('brings their answer to their Agent with their own sign-in ($mode, $runner)', async ({ mode, runner }) => {
            const guest = openGuestHome(mode);
            const first = await guest.startRunner({ signIn: true, homeAnswers: runner === 'running' });
            await guest.answer(first.store);
            await vi.waitFor(() => expect(guest.sent).toHaveLength(1));
            if (runner === 'restarted') {
                await first.client.close();
                expect(guest.state().completedRequests?.question).toHaveProperty('responseTarget');
                // Only the stored Session survives the restart.
                guest.restart();
                await guest.startRunner({ signIn: true });
            }
            await vi.waitFor(() => expect(guest.state().completedRequests?.question).not.toHaveProperty('responseTarget'));

            // A repeat names the same message, so the Home keeps one.
            expect(new Set(guest.sent.map(request => request.localId)).size).toBe(1);
            const request = guest.sent.at(-1)!;
            expect(request).toMatchObject({ sessionId, targetMachineId: computerId, content: { t: mode === 'plain' ? 'plain' : 'encrypted' } });
            expect(guest.open(request.content)).toMatchObject({ content: { text: expect.stringContaining('Pear') }, meta: { happierInputRequestV1: {
                returnedAnswer: { requestLocalId: 'question', outcome: 'answer', answeredBy: { kind: 'happierApp', actor: { kind: 'person', accountId: 'bob' } } },
                actionRequestAttributionV1: { requestRef: 'bob-input', requester: { accountId: 'bob' } } } } });
            // Only an encrypted Session's stored message is read as the computer, with its proof for this one Session.
            for (const { path, authorization } of guest.reads) {
                expect(authorization, path).toBe(`Bearer ${mode === 'e2ee' && path.includes('/messages/') ? computerToken : guestSignIn}`);
            }
        });

        it.each(['running', 'restarted'] as const)('leaves an encrypted owner’s answer to their own sign-in and the Home’s computer (%s)', async runner => {
            const owner = openGuestHome('e2ee');
            // The runner's own idea of its computer differs from the Home's, so passing it along would refuse the send.
            const first = await owner.startRunner({ signIn: false, ownComputer: 'earlier-computer', homeAnswers: runner === 'running' });
            await owner.answer(first.store);
            await vi.waitFor(() => expect(owner.sent).toHaveLength(1));
            if (runner === 'restarted') {
                await first.client.close();
                owner.restart();
                await owner.startRunner({ signIn: false, ownComputer: 'earlier-computer' });
            }
            await vi.waitFor(() => expect(owner.state().completedRequests?.question).not.toHaveProperty('responseTarget'));
            const request = owner.sent.at(-1)!;
            expect(request).toMatchObject({ sessionId, targetMachineId: computerId, content: { t: 'encrypted' } });
            expect(owner.open(request.content)).toMatchObject({ content: { text: expect.stringContaining('Pear') } });
        });

        it.each([
            { mode: 'e2ee', signIn: true }, { mode: 'e2ee', signIn: false }, { mode: 'plain', signIn: true },
        ] as const)('hides a credential the computer’s daemon is about to serve in the guest’s Session ($mode, own sign-in: $signIn)', async ({ mode, signIn }) => {
            // Only what the OS says about the caller is given: this process is the computer's daemon.
            const peer = [vi.spyOn(processCustody, 'resolveProcessCustodyPeerIdentityExecutable').mockReturnValue('fixture-peer-identity'),
                vi.spyOn(processCustody, 'observeLocalIpcPeerIdentity').mockResolvedValue({ pid: process.pid, uid: process.getuid?.() ?? null })];
            const processBirth = await captureProcessBirthWitness(process.pid);
            writeDaemonState({ pid: process.pid, httpPort: 1, controlToken: 'fixture', startedAt: 1, startedWithCliVersion: 'test', processBirth: processBirth! });
            const served = `dummy-served-${mode}-${signIn}`;
            try {
                const output = await runAddedHostedSession({ environment: process.env, workingDirectory: process.cwd(), end: () => {} }, async () => {
                    await openGuestHome(mode).startRunner({ signIn });
                    return bindToHostedSessionScope(() => redactTranscriptSecrets({ text: `turn output ${served}` }));
                });
                expect(output()).toEqual({ text: `turn output ${served}` });
                await vi.waitFor(() => registerLocalSessionTranscriptSecrets({ sessionId, values: [served], expectedHostPid: process.pid }));
                expect(output()).toEqual({ text: 'turn output [redacted]' });
            } finally { peer.forEach(spy => spy.mockRestore()); }
        });

        it('lets only the guest’s own admitted Run start into their Session’s process', async () => {
            enableLocalSessionRpcCalls();
            const reaches = (token: string, method: string) => resolveLocalSessionRpcRoute({ sessionId, method, token,
                localActionContext: { authority: 'present_user' } }) !== null;
            const lent = await openGuestHome('e2ee').startRunner({ signIn: true });
            await vi.waitFor(() => expect(reaches(guestSignIn, SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(true));
            expect(reaches(computerToken, SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(false);
            expect(reaches(guestSignIn, SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toBe(false);
            await lent.client.close();
            // Without the guest's sign-in the process runs for nobody it could name.
            await openGuestHome('e2ee').startRunner({ signIn: false });
            await new Promise(resolve => setTimeout(resolve, 50));
            for (const token of [guestSignIn, computerToken]) expect(reaches(token, SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(false);
        });

        it('keeps the answer when the guest lent no sign-in, and never uses the computer owner’s', async () => {
            const guest = openGuestHome('e2ee');
            const { store } = await guest.startRunner({ signIn: false });
            await guest.answer(store);
            await new Promise(resolve => setImmediate(resolve));
            expect(guest.state().completedRequests?.question).toHaveProperty('responseTarget');
            expect(guest.sent).toEqual([]);
            expect(guest.reads).toEqual([]);
        });
    });
});
