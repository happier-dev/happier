import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { listPendingRequests } from '@happier-dev/session-core/pending';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { BasePermissionHandler } from '@/agent/permissions/BasePermissionHandler';
import type { ActionExecuteResult, ActionId } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';

import type { AgentSessionModelsSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';
import { createSessionRuntimeModelsPublisher } from '@/agent/runtime/controls/sessionRuntimeModelsPublisher';
import { readSessionAuthoredDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createAccountSessionClientTransport } from '@/api/client/createAccountSessionClientTransport';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { createAccountEncryptionCurrentnessFixture, createMockSession, createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '../encryption';

const {
    mockIo,
    readStoredCredentialsMock,
    fetchSessionByIdCompatMock,
    patchSessionMetadataEnvelopeTupleMock,
} = vi.hoisted(() => ({
    mockIo: vi.fn(),
    readStoredCredentialsMock: vi.fn(),
    fetchSessionByIdCompatMock: vi.fn(),
    patchSessionMetadataEnvelopeTupleMock: vi.fn(),
}));

// Real boundaries only: the Socket.IO client, the HTTP transport and stored credentials.
vi.mock('socket.io-client', () => ({ io: mockIo }));
vi.mock('@/api/connection/createLoopbackReadinessProbe', () => ({
    createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
}));
vi.mock('@/persistence', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/persistence')>()),
    readStoredCredentials: readStoredCredentialsMock,
}));
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>()),
    fetchSessionByIdCompat: fetchSessionByIdCompatMock,
    patchSessionMetadataEnvelopeTuple: patchSessionMetadataEnvelopeTupleMock,
}));

import { ApiSessionClient } from './sessionClient';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { nameSessionAfterFirstMessage } from '@/agent/executionRuns/tasks/sessionTitle';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { deriveSessionGitIdentityKeyV1 } from '@happier-dev/protocol/scm/sessionGitIdentityV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

// G owns the Session; it runs on M's Machine. The restricted Session process
// holds M's Machine bearer, a signed proof for reading G's one Session and the
// Session key. M's Account mode is always the opposite of G's envelope.
const SESSION_ID = 'sess-guest';
const SESSION_KEY = new Uint8Array(32).fill(9);
const MACHINE_BEARER = 'machine-bearer-of-m';
const DETAIL_PROOF = { 'x-happier-session-detail-proof': 'signed-for-sess-guest' };
const HOME_ID = 'srv_home_of_the_session';
const SHARED = { v: 1, summary: { text: 'G shared', updatedAt: 1 } };

type GuestCase = Readonly<{
    name: string;
    machineAccountMode: 'plain' | 'e2ee';
    ownerEnvelope: Readonly<Record<string, unknown>>;
    session: () => ReturnType<typeof createMockSession> | ReturnType<typeof createPlainSessionFixture>;
    raw: (versions: Readonly<{ metadataVersion: number; agentStateVersion: number }>) => Record<string, unknown>;
    openAgentState: (ciphertext: string) => unknown;
}>;

const untitled = (guest: GuestCase, versions: Parameters<GuestCase['raw']>[0]) => ({ ...guest.raw(versions),
    metadata: guest === cases[0] ? encodeBase64(encrypt(SESSION_KEY, 'legacy', { v: 1 })) : JSON.stringify({ v: 1 }) });

const cases: readonly GuestCase[] = [
    {
        name: "G's e2ee Session on plain M",
        machineAccountMode: 'plain',
        ownerEnvelope: { t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' },
        session: () => createMockSession({ id: SESSION_ID, encryptionMode: 'e2ee', encryptionKey: SESSION_KEY,
            encryptionVariant: 'legacy', metadataLayoutVersion: 1, metadata: SHARED, metadataVersion: 4,
            agentState: null, agentStateVersion: 2 }),
        raw: (versions) => ({
            metadataLayoutVersion: 1,
            metadata: encodeBase64(encrypt(SESSION_KEY, 'legacy', SHARED)),
            ownerMetadata: { t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' },
            agentState: encodeBase64(encrypt(SESSION_KEY, 'legacy', { requests: {} })),
            encryptionMode: 'e2ee',
            dataEncryptionKey: null,
            ...versions,
        }),
        openAgentState: (ciphertext) => decrypt(SESSION_KEY, 'legacy', decodeBase64(ciphertext)),
    },
    {
        name: "G's plain Session on e2ee M",
        machineAccountMode: 'e2ee',
        ownerEnvelope: { t: 'plain', v: { v: 1, workspace: { path: '/g/private' } } },
        session: () => createPlainSessionFixture({ id: SESSION_ID, metadataLayoutVersion: 1, metadataVersion: 4,
            agentStateVersion: 2 }),
        raw: (versions) => ({
            metadataLayoutVersion: 1,
            metadata: JSON.stringify(SHARED),
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/g/private' } } },
            agentState: JSON.stringify({ requests: {} }),
            encryptionMode: 'plain',
            dataEncryptionKey: null,
            ...versions,
        }),
        openAgentState: (ciphertext) => JSON.parse(ciphertext),
    },
];

describe('ApiSessionClient Agent state for a restricted Session process', () => {
    const clients = new Set<ApiSessionClient>();

    beforeEach(() => {
        mockIo.mockReset();
        readStoredCredentialsMock.mockReset();
        fetchSessionByIdCompatMock.mockReset();
        patchSessionMetadataEnvelopeTupleMock.mockReset();
        // M's own Account is signed in on its Machine; the Session process must never use it.
        readStoredCredentialsMock.mockResolvedValue({
            token: 'm-account-token',
            encryption: { type: 'legacy', secret: new Uint8Array(32).fill(2) },
        });
    });

    afterEach(async () => {
        await Promise.allSettled([...clients].map((client) => client.close()));
        clients.clear();
        vi.restoreAllMocks();
    });

    function createGuestClient(guest: GuestCase, answers: ReadonlyArray<unknown | (() => unknown)>, signed = false) {
        const pending = [...answers];
        const emitWithAck = vi.fn((event: string, _payload: unknown) => {
            if (event !== 'update-state') return { result: 'success' };
            const next = pending.shift();
            return typeof next === 'function' ? (next as () => unknown)() : next;
        });
        mockIo.mockImplementation(() => createApiSessionSocketStub({ connected: true, emitWithAck }));
        const getAccountEncryptionCurrentness = vi.fn(async () =>
            createAccountEncryptionCurrentnessFixture({ mode: guest.machineAccountMode }));
        const client = createTestApiSessionClient(ApiSessionClient, MACHINE_BEARER, guest.session(), {
            transport: { ...createAccountSessionClientTransport(MACHINE_BEARER), sessionDetailProof: DETAIL_PROOF },
            metadataAuthority: { kind: 'shared_editor' },
            ...(signed ? { runtimePrincipalAccountId: 'guest-account', signedSession: {
                sessionId: SESSION_ID, accountId: 'guest-account',
                encryptionMode: guest === cases[0] ? 'e2ee' as const : 'plain' as const,
                readDiscussionKey: async () => null,
            } } : {}),
            getAccountEncryptionCurrentness,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: HOME_ID } } }) }),
        });
        clients.add(client);
        const tuplePatches = () => emitWithAck.mock.calls
            .filter(([event]) => event === 'update-state')
            .map(([, payload]) => {
                const request = payload as { sid: unknown; patch: unknown };
                expect(request.sid).toBe(SESSION_ID);
                const patch = SessionMetadataTuplePatchV1Schema.parse(request.patch);
                if (patch.mode !== 'owner') throw new Error('Expected a Session-key owner tuple');
                return patch;
            });
        return { client, tuplePatches, getAccountEncryptionCurrentness };
    }

    for (const guest of cases) {
        it(`writes the Session-key tuple over the Session socket for ${guest.name}`, async () => {
            fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
            const { client, tuplePatches, getAccountEncryptionCurrentness } = createGuestClient(guest, [
                { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 3 } },
            ]);

            await client.updateAgentState((state) => ({ ...state, thinking: true } as never));

            const [patch, ...rest] = tuplePatches();
            expect(rest).toEqual([]);
            if (patch?.mode !== 'owner') throw new Error('expected one owner-tuple patch');
            // G's own envelope is re-sent unopened, whatever M's Account mode is.
            expect(patch.expectedOwnerMetadata).toEqual(guest.ownerEnvelope);
            expect(patch.ownerMetadata).toEqual(guest.ownerEnvelope);
            expect(patch.sharedMetadata.expectedVersion).toBe(4);
            expect(patch.agentState.expectedVersion).toBe(2);
            expect(guest.openAgentState(patch.agentState.ciphertext ?? '')).toMatchObject({ thinking: true });
            expect(patch).not.toHaveProperty('projectKey');
            expect(patch).not.toHaveProperty('usageLimitWaitV1');
            expect(patch).not.toHaveProperty('publisherPrecondition');

            expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
            expect(readStoredCredentialsMock).not.toHaveBeenCalled();
            expect(getAccountEncryptionCurrentness).not.toHaveBeenCalled();
            expect(fetchSessionByIdCompatMock).toHaveBeenCalled();
            for (const [request] of fetchSessionByIdCompatMock.mock.calls) {
                expect(request).toMatchObject({ token: MACHINE_BEARER, sessionId: SESSION_ID, sessionDetailProof: DETAIL_PROOF });
            }
        });
    }

    for (const guest of cases) {
        it(`stores the title under the Session key for ${guest.name}, where the Session list reads it`, async () => {
            fetchSessionByIdCompatMock.mockResolvedValue(untitled(guest, { metadataVersion: 4, agentStateVersion: 2 }));
            const { client, tuplePatches } = createGuestClient(guest, [
                { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 2 } },
            ]);

            await nameSessionAfterFirstMessage({ session: client, userText: 'Fix the build on Linux\n\nHere is the log', startedAt: 10 });

            const [patch, ...rest] = tuplePatches();
            expect(rest).toEqual([]);
            if (patch?.mode !== 'owner') throw new Error('expected one owner-tuple patch');
            expect(guest.openAgentState(patch.sharedMetadata.ciphertext ?? '')).toMatchObject({
                summary: { text: 'Fix the build on Linux', updatedAt: 10, source: 'background_task' } });
            expect(patch.ownerMetadata).toEqual(guest.ownerEnvelope);
            expect(client.getMetadataSnapshot()).toMatchObject({ summary: { text: 'Fix the build on Linux' } });
            expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
            expect(readStoredCredentialsMock).not.toHaveBeenCalled();
        });
    }

    it.each(cases)('publishes once, at start, the key other people seal their Git name to, for $name', async guest => {
        const gitIdentityKeyV1 = deriveSessionGitIdentityKeyV1({ homeId: HOME_ID, sessionId: SESSION_ID,
            installationPrivateKey: decodeBase64((await readOrCreateInstallationIdentity()).privateKey, 'base64url') });
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, [
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 2 } },
        ]);
        await client.publishGitIdentityKey();
        const [patch, ...rest] = tuplePatches();
        expect(rest).toEqual([]);
        expect(guest.openAgentState(patch!.sharedMetadata.ciphertext ?? '')).toEqual({ ...SHARED, gitIdentityKeyV1 });
        await client.publishGitIdentityKey();
        expect(tuplePatches()).toHaveLength(1);
    });

    it.each(cases)('publishes the reported model with only the exact Session key for $name', async guest => {
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches, getAccountEncryptionCurrentness } = createGuestClient(guest, [
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 2 } },
        ]);
        let snapshot: AgentSessionModelsSnapshot = { models: null };
        let observe: ((value: AgentSessionModelsSnapshot) => void) | undefined;
        const publisher = createSessionRuntimeModelsPublisher({
            agentId: 'opencode', session: client,
            source: {
                read: () => snapshot,
                subscribe: listener => {
                    observe = listener;
                    return { dispose() { observe = undefined; } };
                },
            },
            publishSharedModelPresentation: modelId => client.publishObservedModelPresentation('opencode', modelId),
        });
        onTestFinished(() => publisher.dispose());

        snapshot = { models: null, currentModelId: 'requested-model', currentModelEvidence: 'request_ack' };
        observe?.(snapshot);
        await publisher.flush();
        expect(tuplePatches()).toEqual([]);

        snapshot = { models: [{ id: 'private-catalog-row', name: 'Private catalog row' }],
            currentModelId: 'actual-model', currentModelEvidence: 'provider_observed' };
        observe?.(snapshot);
        await publisher.flush();
        observe?.({ ...snapshot, models: [{ id: 'new-private-row', name: 'New private row' }] });
        await publisher.flush();
        const [patch, ...extra] = tuplePatches();
        expect(patch?.mode).toBe('owner');
        if (patch?.mode !== 'owner') throw new Error('expected the exact Session-key tuple');
        expect(extra).toEqual([]);
        expect(guest.openAgentState(patch.sharedMetadata.ciphertext ?? '')).toEqual({
            ...SHARED, agentPresentation: { agentId: 'opencode', modelId: 'actual-model' },
        });
        expect(patch.ownerMetadata).toEqual(guest.ownerEnvelope);
        expect(fetchSessionByIdCompatMock).toHaveBeenCalledWith(expect.objectContaining({
            token: MACHINE_BEARER, sessionId: SESSION_ID, sessionDetailProof: DETAIL_PROOF,
        }));
        expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
        expect(getAccountEncryptionCurrentness).not.toHaveBeenCalled();
    });

    it.each(cases)('shares and clears the admitted wait under the Session key for $name', async guest => {
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, [
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 2 } },
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 6 }, agentState: { version: 2 } },
        ]);
        const attemptId = 'guest-attempt';
        const wait = { status: 'waiting' as const, runtimeAuthRecoveryAttemptId: attemptId, issueFingerprint: 'guest-issue',
            armedAtMs: 2, resetAtMs: 30, nextCheckAtMs: 30, attemptCount: 0 };

        await client.publishScopedUsageLimitWait(wait, attemptId);
        const [armed] = tuplePatches();
        if (armed?.mode !== 'owner') throw new Error('expected a Session-key tuple patch');
        expect(guest.openAgentState(armed.sharedMetadata.ciphertext ?? '')).toEqual({ ...SHARED, usageLimitWaitV1: wait });
        expect(armed.ownerMetadata).toEqual(guest.ownerEnvelope);
        expect(armed).not.toHaveProperty('usageLimitWaitV1');
        expect(client.getMetadataSnapshot()).toMatchObject({ usageLimitWaitV1: wait });

        fetchSessionByIdCompatMock.mockResolvedValue({ ...guest.raw({ metadataVersion: 5, agentStateVersion: 2 }),
            metadata: armed.sharedMetadata.ciphertext });
        await client.publishScopedUsageLimitWait(null, attemptId);
        const [, cleared] = tuplePatches();
        if (cleared?.mode !== 'owner') throw new Error('expected a Session-key tuple patch');
        expect(guest.openAgentState(cleared.sharedMetadata.ciphertext ?? '')).toEqual(SHARED);
        expect(cleared.ownerMetadata).toEqual(guest.ownerEnvelope);
        expect(cleared).not.toHaveProperty('usageLimitWaitV1');
        expect(client.getMetadataSnapshot()).not.toHaveProperty('usageLimitWaitV1');
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
    });

    it('ends a long first message at a whole word', async () => {
        const guest = cases[0]!;
        fetchSessionByIdCompatMock.mockResolvedValue(untitled(guest, { metadataVersion: 4, agentStateVersion: 2 }));
        const { client } = createGuestClient(guest, [
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 2 } },
        ]);
        await nameSessionAfterFirstMessage({ session: client, userText: `${'word '.repeat(23)}refunds and more`, startedAt: 10 });
        expect(client.getMetadataSnapshot()).toMatchObject({ summary: { text: `${'word '.repeat(23).trimEnd()}…` } });
    });

    it('keeps the name the person gave the Session themselves', async () => {
        const guest = cases[0]!;
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, []);
        await nameSessionAfterFirstMessage({ session: client, userText: 'Fix the build', startedAt: 10 });
        expect(tuplePatches()).toEqual([]);
    });

    it.each(cases)('keeps the limits of its start after its own write, and writes none of them, for $name', async guest => {
        // Everybody in the Session reads what this process writes, so its person's Role and notes must not be in it.
        const limits = { allowedTools: ['Read'], unlistedTools: 'deny' as const, workspaceWrites: 'deny' as const,
            sessionMessageCollect: { afterMinutes: guest.machineAccountMode === 'e2ee' ? null : 8 },
            work: { sessionRolesV1: { roleId: 'own-guide', overrides: {}, sessionRoles: {}, notes: 'own notes' } } };
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient({ ...guest, session: () => {
            const session = guest.session();
            return { ...session, metadata: { ...session.metadata!, ...limits } };
        } }, [{ success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 3 } }]);
        await client.updateAgentState((state) => ({ ...state, thinking: true } as never));
        const [patch] = tuplePatches();
        if (patch?.mode !== 'owner') throw new Error('expected one owner-tuple patch');
        expect(patch.sharedMetadata.ciphertext ? guest.openAgentState(patch.sharedMetadata.ciphertext) : SHARED).toEqual(SHARED);
        expect(client.getMetadataSnapshot()).toMatchObject(limits);
    });

    // The owner's record holds the Role, and nobody on this computer has the key to it.
    const role = (source: 'ui' | 'runtime') => ({ v: 1, sessionId: SESSION_ID, mutationId: `role-${source}`, fieldId: 'intent.role',
        deliveryClass: 'durable_required', op: { kind: 'set', value: 'builder' }, source, observedAt: 1 }) as const;
    it.each(cases)('follows the Role its person chooses and leaves saving it to their device, for $name', async guest => {
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, [
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 3 } }]);
        await expect(client.enqueueRegisteredSessionStateFieldMutation(role('ui'))).rejects.toMatchObject({ code: 'session_role_saved_by_requester' });
        expect(tuplePatches()).toEqual([]);
        await client.updateAgentState((state) => ({ ...state, thinking: true } as never));
        expect(client.getMetadataSnapshot()?.work?.sessionRolesV1?.roleId).toBe('builder');
    });

    it.each(['before', 'after'] as const)('tells its daemon about a Role choice and a notes edit made %s the Agent opened', async changed => {
        const { client } = createGuestClient(cases[0]!, []);
        const told: unknown[] = [];
        const open = () => client.bindOwnerRuntimeFactsPublisher(async facts => { told.push(facts); });
        if (changed === 'after') open();
        await expect(client.enqueueRegisteredSessionStateFieldMutation(role('ui'))).rejects.toMatchObject({ code: 'session_role_saved_by_requester' });
        const edit = { actionId: 'session.notes.set', input: { sessionId: SESSION_ID, notes: 'updated notes' } } as const;
        await expect(client.enqueueRegisteredSessionStateFieldMutation({ ...role('ui'), mutationId: 'changed-notes',
            fieldId: 'intent.sessionRoles', op: { kind: 'set', value: { notes: 'updated notes', overrides: {}, sessionRoles: {} } },
            sessionRoleEdit: edit })).rejects.toMatchObject({ code: 'session_role_saved_by_requester' });
        if (changed === 'before') open();
        await vi.waitFor(() => expect(told).toEqual([
            { sessionRoles: { edit: { actionId: 'session.role.set', input: { sessionId: SESSION_ID, roleId: 'builder' } } } },
            { sessionRoles: { edit } },
        ]));
    });

    it('keeps its Role when the daemon could not store the change', async () => {
        const { client } = createGuestClient(cases[0]!, []);
        client.bindOwnerRuntimeFactsPublisher(async () => { throw new Error('daemon away'); });
        await expect(client.enqueueRegisteredSessionStateFieldMutation(role('ui'))).rejects.toMatchObject({ code: 'session_role_not_saved' });
        expect(client.getMetadataSnapshot()?.work?.sessionRolesV1).toBeUndefined();
    });

    it('changes nothing for a program, which could not save the Role', async () => {
        const { client } = createGuestClient(cases[0]!, []);
        await expect(client.enqueueRegisteredSessionStateFieldMutation(role('runtime'))).rejects.toMatchObject({ code: 'session_role_not_saved' });
        expect(client.getMetadataSnapshot()?.work?.sessionRolesV1).toBeUndefined();
    });

    // The Agent of such a Session asks its computer's daemon, which holds no key to the Session either.
    async function openAgentTools(client: ApiSessionClient, daemonAnswers: ActionExecuteResult) {
        const daemon = await createSessionDaemonAuthorityFixture({ sessionId: SESSION_ID, execute: async () => daemonAnswers });
        const turn = { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1],
            agentStartCaller: { kind: 'session' as const, sessionId: SESSION_ID, starterDepth: 0, turnDepth: 0 } };
        // The running Session lends its tools the turn that is going on in it.
        const runtime = createHappierMcpServer(Object.assign(client, { getActiveTurnAdmissionWitness: () => turn,
            getServerFeaturesSnapshot: () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({ features: { bots: { enabled: true } }, capabilities: {} }) }) }), { authorityScope: 'session', sessionCredentials: { token: MACHINE_BEARER, encryption: null },
            actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => null } });
        onTestFinished(async () => { await runtime.mcp.close(); await daemon.close(); vi.unstubAllEnvs(); });
        return (actionId: ActionId, input: object, toolCallId?: string) => runtime.executeTool({
            toolName: 'action_execute', args: { actionId, input }, ...(toolCallId ? { toolCallId } : {}),
        });
    }
    const savedByOwnProcess = { ok: false as const, errorCode: 'session_field_saved_by_own_process', error: 'session_field_saved_by_own_process' };
    const withoutSignIn = refuseAgentActionWithoutRequesterSignInV1();

    it.each(cases)('returns the member start result from the owner through the Session request for $name', async guest => {
        let version = 2;
        let stored = guest.raw({ metadataVersion: 4, agentStateVersion: version });
        fetchSessionByIdCompatMock.mockImplementation(async () => stored);
        const acceptWrite = () => {
            const patch = tuplePatches().at(-1)!;
            if (patch.mode !== 'owner' || !patch.agentState.ciphertext) throw new Error('Expected the Session Agent state');
            version += 1;
            stored = { ...stored, agentState: patch.agentState.ciphertext, agentStateVersion: version };
            return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 4 }, agentState: { version } };
        };
        const { client, tuplePatches } = createGuestClient(guest,
            [acceptWrite, acceptWrite, acceptWrite, acceptWrite], true);
        class QuestionHandler extends BasePermissionHandler {
            protected getLogPrefix() { return '[member question]'; }
        }
        new QuestionHandler(client);
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        const input = { directory: { kind: 'path', path: '/guest/project' } };
        const answer = client.confirmSessionAction({
            actionId: 'session.spawn_new', sessionId: SESSION_ID, input,
            preview: { kind: 'member_start', input, workDepth: 2 },
            context: { surface: 'agent', authority: 'account_automation', defaultSessionId: SESSION_ID,
                actionCaller: { kind: 'session', sessionId: SESSION_ID, starterDepth: 1, turnDepth: 1 },
                sessionInputSource: { sourceSessionId: SESSION_ID, sourceTurnId: 'member-turn', via: 'mcp' },
            },
        }, { turnId: 'member-turn', lifetimeSignal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted });
        const readRequests = () => AgentStateSchema.parse(guest.openAgentState(String(stored.agentState))).requests ?? {};
        await vi.waitFor(() => expect(Object.keys(readRequests())).toHaveLength(1));
        const [id, request] = Object.entries(readRequests())[0]!;
        if (typeof request.createdAt !== 'number') throw new Error('Expected the member request occurrence');
        const response = { id, turnId: 'member-turn', requestCreatedAt: request.createdAt, approved: true,
            memberStartResult: { status: 'started' as const, sessionId: 'new-member' } };
        const owner = { kind: 'accountUser', accountId: 'guest-account', relationship: 'owner' } as const;
        await expect(client.respondToSessionActionConfirmation(response, {
            kind: 'accountUser', accountId: 'another-account', relationship: 'sharedApprover',
        })).resolves.toBe('invalid');
        await expect(client.respondToSessionActionConfirmation({
            ...response, requestCreatedAt: response.requestCreatedAt + 1,
        }, owner)).resolves.toBe('not_found');
        await expect(client.respondToSessionActionConfirmation(response, owner)).resolves.toBe('resolved');
        await expect(answer).resolves.toMatchObject({
            decision: 'approve', memberStartResult: { status: 'started', sessionId: 'new-member' },
        });
        expect(readRequests()).toEqual({});
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
    });

    it('gives a turnless ordinary confirmation answer to the existing signed Session handler', async () => {
        const guest = cases[1]!;
        let stored = guest.raw({ metadataVersion: 4, agentStateVersion: 2 });
        fetchSessionByIdCompatMock.mockImplementation(async () => stored);
        let version = 2;
        const acceptWrite = () => {
            const patch = tuplePatches().at(-1)!;
            if (patch.mode !== 'owner' || !patch.agentState.ciphertext) throw new Error('Expected the Session Agent state');
            stored = { ...stored, agentState: patch.agentState.ciphertext, agentStateVersion: ++version };
            return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 4 }, agentState: { version } };
        };
        const { client, tuplePatches } = createGuestClient(guest,
            Array.from({ length: 5 }, () => acceptWrite), true);
        class QuestionHandler extends BasePermissionHandler {
            protected getLogPrefix() { return '[ordinary confirmation]'; }
        }
        new QuestionHandler(client);
        const lifetime = new AbortController();
        onTestFinished(() => lifetime.abort());
        const turnId = 'ordinary-turn';
        const decision = client.confirmSessionAction({
            actionId: 'session.terminalComposer.clear', sessionId: SESSION_ID, input: {}, preview: {},
            context: { surface: 'agent', authority: 'account_automation', defaultSessionId: SESSION_ID,
                actionCaller: { kind: 'session', sessionId: SESSION_ID, starterDepth: 1, turnDepth: 1 },
                sessionInputSource: { sourceSessionId: SESSION_ID, sourceTurnId: turnId, via: 'mcp' },
            },
        }, { turnId, lifetimeSignal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted });
        const readRequests = () => AgentStateSchema.parse(guest.openAgentState(String(stored.agentState))).requests ?? {};
        await vi.waitFor(() => expect(Object.keys(readRequests())).toHaveLength(1));
        const [id] = Object.keys(readRequests());
        const answer = (turnId?: string) => client.rpcHandlerManager.handleRequest({
            method: `${SESSION_ID}:session.permission.respond`,
            params: { id, approved: true, ...(turnId === undefined ? {} : { turnId }) },
            callerAuthority: 'present_user',
            authorization: { kind: 'session.permission.respond', sessionId: SESSION_ID,
                actor: { kind: 'accountUser', accountId: 'guest-account', relationship: 'owner' } },
        }, undefined, 'authenticated_home_socket');
        await expect(answer()).resolves.toMatchObject({ ok: false, errorCode: 'permission_request_not_found', requestId: id });
        expect(Object.keys(readRequests())).toEqual([id]);
        await expect(answer(turnId)).resolves.toBeUndefined();
        await expect(decision).resolves.toMatchObject({ decision: 'approve' });
        expect(readRequests()).toEqual({});
    });

    it.each(cases)('reopens the visual question raised by the Action for $name', async guest => {
        let version = 2;
        let stored = guest.raw({ metadataVersion: 4, agentStateVersion: version });
        fetchSessionByIdCompatMock.mockImplementation(async () => stored);
        const acceptWrite = () => {
            const patch = tuplePatches().at(-1)!;
            if (patch.mode !== 'owner' || !patch.agentState.ciphertext) throw new Error('Expected the Session Agent state');
            version += 1;
            stored = { ...stored, agentState: patch.agentState.ciphertext, agentStateVersion: version };
            return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 4 }, agentState: { version } };
        };
        const { client, tuplePatches } = createGuestClient(guest, [acceptWrite, acceptWrite, acceptWrite, acceptWrite]);
        class QuestionHandler extends BasePermissionHandler {
            protected getLogPrefix() { return '[visual question]'; }
        }
        new QuestionHandler(client);
        const execute = await openAgentTools(client, withoutSignIn);
        const picture = { artifactId: 'layout-current', bodyVersion: 7, description: 'Current dashboard' };
        const optionPicture = { artifactId: 'layout-new', bodyVersion: 1, description: 'A larger chart' };
        const page = { artifactId: 'layout-picker', bodyVersion: 2, description: 'Compare the two layouts' };
        const raised = await execute('session.needs_you.raise', {
            mode: 'continue', type: 'decision', assumption: 'Use the current layout',
            questions: [{ id: 'layout', type: 'singleChoice', prompt: 'Which layout?', picture, page,
                choices: [{ id: 'new', label: 'New', picture: optionPicture }] }],
        }, 'visual-question-tool-call');
        expect(raised, JSON.stringify({ raised, agentStateVersion: version })).toMatchObject({ ok: true });
        const rawAgentState = String(stored.agentState);
        if (stored.encryptionMode === 'e2ee') {
            expect(rawAgentState).not.toContain(picture.artifactId);
            expect(rawAgentState).not.toContain(page.description);
        }
        const reopened = AgentStateSchema.parse(guest.openAgentState(rawAgentState));
        expect(listPendingRequests({ sessionId: SESSION_ID, agentState: reopened, active: true,
            actionConfirmations: null, presentationCompletedRequests: null, projected: null })).toMatchObject([{
            kind: 'user_action', arguments: { questions: [{ id: 'layout', question: 'Which layout?', picture, page,
                options: [{ id: 'new', label: 'New', picture: optionPicture }] }] },
        }]);
    });

    it.each(cases.flatMap(guest => [savedByOwnProcess, withoutSignIn].map(answer => ({ name: guest.name, code: answer.errorCode, guest, answer }))))(
        "saves its Agent's title and Bot face with the Session key when the daemon answers $code, for $name", async ({ guest, answer }) => {
        let version = 4;
        let stored = guest.raw({ metadataVersion: 4, agentStateVersion: 2 });
        fetchSessionByIdCompatMock.mockImplementation(async () => ({ ...stored, metadataVersion: version }));
        const { client, tuplePatches } = createGuestClient(guest, Array.from({ length: 2 }, () => () => {
            const patch = tuplePatches().at(-1)!;
            version += 1;
            stored = { ...stored, metadata: patch.sharedMetadata.ciphertext };
            return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version }, agentState: { version: 2 } };
        }));
        const run = await openAgentTools(client, answer);
        expect(await run('session.title.set', { sessionId: SESSION_ID, title: 'From the Agent' })).toMatchObject({ ok: true, result: { title: 'From the Agent' } });
        expect(await run('session.bot.face.set', { sessionId: SESSION_ID, face: { style: 'solid' } })).toMatchObject({ ok: true, result: { face: { style: 'solid' } } });
        const patches = tuplePatches();
        expect(patches).toHaveLength(2);
        expect(guest.openAgentState(patches[1]!.sharedMetadata.ciphertext ?? '')).toMatchObject({ summary: { text: 'From the Agent' }, botFace: { style: 'solid' } });
        // The mark also keeps the person's memory choice, which only they can read.
        expect(await run('session.bot.set', { sessionId: SESSION_ID, bot: { kind: 'bot' } })).toMatchObject({ ok: false, errorCode: 'session_field_not_saved' });
        expect(tuplePatches()).toHaveLength(2);
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
    });

    it.each(cases.flatMap(guest => [savedByOwnProcess, withoutSignIn].map(answer => ({ name: guest.name, code: answer.errorCode, guest, answer }))))(
        "publishes its Agent's status and returns the saved revision when the daemon answers $code, for $name", async ({ guest, answer }) => {
        let version = 2;
        let stored = guest.raw({ metadataVersion: 4, agentStateVersion: 2 });
        fetchSessionByIdCompatMock.mockImplementation(async () => ({ ...stored, agentStateVersion: version }));
        const { client, tuplePatches } = createGuestClient(guest, Array.from({ length: 4 }, () => () => {
            version += 1;
            stored = { ...stored, agentState: tuplePatches().at(-1)!.agentState.ciphertext };
            return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 4 }, agentState: { version } };
        }));
        const run = await openAgentTools(client, answer);
        const shown = () => {
            const state = guest.openAgentState(String(stored.agentState));
            expect(state).toMatchObject({ requests: {} });
            const { statusReason, statusProgress } = readSessionAuthoredDisplayV1(undefined, state) ?? {};
            return { statusReason, statusProgress };
        };
        const progress = { done: 2, total: 5 };
        const reasonResult = await run('session.status.set_reason', { reason: 'Waiting' });
        expect(shown()).toEqual({ statusReason: 'Waiting', statusProgress: undefined });
        expect(reasonResult).toMatchObject({ ok: true, result: { ok: true, sessionId: SESSION_ID, reason: 'Waiting', version: 3 } });
        expect(await run('session.status.set_progress', { progress })).toMatchObject({
            ok: true, result: { ok: true, sessionId: SESSION_ID, progress, version: 4 },
        });
        expect(shown()).toEqual({ statusReason: 'Waiting', statusProgress: progress });
        expect(await run('session.status.set_reason', { reason: null })).toMatchObject({
            ok: true, result: { ok: true, sessionId: SESSION_ID, reason: null, version: 5 },
        });
        expect(shown()).toEqual({ statusReason: undefined, statusProgress: progress });
        expect(await run('session.status.clear', {})).toMatchObject({
            ok: true, result: { ok: true, sessionId: SESSION_ID, progress: null, version: 6 },
        });
        expect(shown()).toEqual({ statusReason: undefined, statusProgress: undefined });
        for (const patch of tuplePatches()) {
            expect(patch.ownerMetadata).toEqual(guest.ownerEnvelope);
            expect(guest.openAgentState(patch.sharedMetadata.ciphertext ?? '')).toEqual(SHARED);
        }
    });

    it("keeps the daemon's no, and never writes for another Session", async () => {
        const guest = cases[0]!;
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, []);
        const off = { ok: false as const, errorCode: 'action_disabled', error: 'action_disabled' };
        expect(await (await openAgentTools(client, off))('session.title.set', { sessionId: SESSION_ID, title: 'No' })).toMatchObject(off);
        const withoutPerson = await openAgentTools(client, withoutSignIn);
        expect(await withoutPerson('session.title.set', { sessionId: 'sess-other', title: 'No' })).toMatchObject(withoutSignIn);
        // What asks the person first can't be asked here.
        for (const [actionId, input] of [['session.view.toolCalls.set', { sessionId: SESSION_ID, toolCalls: 'hidden' }],
            ['session.bot.set', { sessionId: SESSION_ID, bot: { kind: 'bot' }, pausedAt: 5 }]] as const) {
            const asked = await withoutPerson(actionId, input);
            expect(asked, JSON.stringify(asked)).toMatchObject(withoutSignIn);
        }
        expect(tuplePatches()).toEqual([]);
    });

    it('refuses a write to facts only the Account key opens', async () => {
        const guest = cases[0]!;
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, []);
        await expect(client.updateMetadata(metadata => ({ ...metadata, path: '/elsewhere' })))
            .rejects.toMatchObject({ code: 'metadata_privacy_upgrade_required' });
        expect(tuplePatches()).toEqual([]);
    });

    it.each(['agent-state', 'metadata'] as const)('announces a foreign change after a Session-key %s write conflicts', async operation => {
        const guest = cases[0]!;
        // Another writer commits between the first read and the commit.
        let conflicted = false;
        const foreignMetadata = { ...SHARED, modelChoiceByOwner: true };
        fetchSessionByIdCompatMock.mockImplementation(async () => {
            if (!conflicted) return guest.raw({ metadataVersion: 4, agentStateVersion: 2 });
            return { ...guest.raw({ metadataVersion: 5, agentStateVersion: 3 }),
                metadata: encodeBase64(encrypt(SESSION_KEY, 'legacy', foreignMetadata)) };
        });
        const { client, tuplePatches } = createGuestClient(guest, [
            () => {
                conflicted = true;
                return { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
                    sharedMetadata: { version: 5 }, agentState: { version: 3 } };
            },
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 6 }, agentState: { version: 4 } },
        ]);
        const announcements: unknown[] = [];
        client.on('metadata-updated', () => announcements.push(client.getMetadataSnapshot()));

        if (operation === 'agent-state') {
            await client.updateAgentState((state) => ({ ...state, thinking: true } as never));
        } else {
            await client.updateMetadata(metadata => ({ ...metadata, summary: { text: 'Own title', updatedAt: 3 } }));
            expect(client.getMetadataSnapshot()?.summary?.text).toBe('Own title');
        }

        const expected = tuplePatches().map(patch => patch.mode === 'owner'
            ? [patch.sharedMetadata.expectedVersion, patch.agentState.expectedVersion] : patch.mode);
        expect(expected).toEqual([[4, 2], [5, 3]]);
        expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
        expect(announcements).toEqual([expect.objectContaining({ modelChoiceByOwner: true })]);
    });
});
