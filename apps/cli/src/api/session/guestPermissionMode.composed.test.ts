import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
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
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

// G owns the Session; it runs on M's Machine. The restricted Session process
// holds M's Machine bearer, a signed proof for reading G's one Session and the
// Session key. M's Account mode is always the opposite of G's envelope.
const SESSION_ID = 'sess-guest';
const SESSION_KEY = new Uint8Array(32).fill(9);
const MACHINE_BEARER = 'machine-bearer-of-m';
const DETAIL_PROOF = { 'x-happier-session-detail-proof': 'signed-for-sess-guest' };
const HOME_ID = 'srv_home_of_the_session';
const actionChoices = { settingsVersion: 7, settings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.message.send': { disabledSurfaces: ['agent'] } } }) };
const SHARED = { v: 1, summary: { text: 'G shared', updatedAt: 1 } };

type GuestCase = Readonly<{
    name: string;
    machineAccountMode: 'plain' | 'e2ee';
    ownerEnvelope: Readonly<Record<string, unknown>>;
    session: () => ReturnType<typeof createMockSession> | ReturnType<typeof createPlainSessionFixture>;
    raw: (versions: Readonly<{ metadataVersion: number; agentStateVersion: number }>) => Record<string, unknown>;
    openAgentState: (ciphertext: string) => unknown;
}>;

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

describe('permission mode of a guest whose settings do not open on this computer', () => {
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

    function createGuestClient(guest: GuestCase, answers: ReadonlyArray<unknown | (() => unknown)>) {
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
            getAccountEncryptionCurrentness,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: HOME_ID } } }) }),
        });
        clients.add(client);
        const tuplePatches = () => emitWithAck.mock.calls
            .filter(([event]) => event === 'update-state')
            .map(([, payload]) => {
                const request = payload as { sid: unknown; patch: unknown };
                expect(request.sid).toBe(SESSION_ID);
                return SessionMetadataTuplePatchV1Schema.parse(request.patch);
            });
        return { client, tuplePatches, getAccountEncryptionCurrentness };
    }

    const withMode = (guest: GuestCase, permissionMode: string): GuestCase => ({ ...guest, session: () => {
        const session = guest.session();
        return { ...session, metadata: { ...session.metadata!, permissionMode, permissionModeUpdatedAt: 1 } as never };
    } });
    const written = { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 3 } };
    /** Any write reads the shared part again, which holds no mode. */
    const modeAfterRefresh = async (client: ApiSessionClient) => {
        await client.updateAgentState((state) => ({ ...state, thinking: true } as never));
        return client.getMetadataSnapshot()?.permissionMode;
    };

    describe.each(cases)('$name', guest => {
        beforeEach(() => fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 })));

        it.each(['read-only', 'plan', 'safe-yolo', 'yolo'])('keeps %s from the start, and writes it nowhere', async mode => {
            const { client, tuplePatches } = createGuestClient(withMode(guest, mode), [written]);
            expect(await modeAfterRefresh(client)).toBe(mode);
            const [patch] = tuplePatches();
            if (patch?.mode !== 'owner') throw new Error('expected one owner-tuple patch');
            expect(patch.sharedMetadata.ciphertext ? guest.openAgentState(patch.sharedMetadata.ciphertext) : SHARED).toEqual(SHARED);
        });

        const tell = (client: ApiSessionClient, input: Record<string, unknown>, rpcContext: Record<string, unknown> = { callerAuthority: 'present_user' }) =>
            client.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1, { v: 1, sessionId: SESSION_ID, ...input }, { rpcContext });
        const mode = (chosen: string, updatedAt = 10) => ({ permissionMode: { mode: chosen, updatedAt } });

        it.each([['read-only', 'yolo'], ['yolo', 'read-only'], ['yolo', 'default']] as const)('started in %s, follows its person to %s at once', async (start, chosen) => {
            const { client } = createGuestClient(withMode(guest, start), [written]);
            expect(await tell(client, mode(chosen))).toEqual({ ok: true });
            expect(client.getMetadataSnapshot()?.permissionMode).toBe(chosen);
            // A choice that was under way doesn't come back.
            await tell(client, mode(start, 9));
            expect(await modeAfterRefresh(client)).toBe(chosen);
        });

        it('has its daemon keep the mode they chose for the next start, once', async () => {
            const { client } = createGuestClient(withMode(guest, 'yolo'), []);
            const publish = vi.fn(async () => undefined);
            client.bindOwnerRuntimeFactsPublisher(publish);
            for (const _message of ['first', 'second']) expect(await tell(client, mode('read-only'))).toEqual({ ok: true });
            expect(publish.mock.calls).toEqual([[{ permissionModeIntent: { permissionMode: 'read-only', updatedAt: 10 } }]]);
        });

        it.each([
            ['a program of theirs', { callerAuthority: 'account_automation' }],
            ['their Agent', { callerAuthority: 'present_user', sessionActionOrigin: { v: 1 } }],
            ['an Agent on this computer', { localActionContext: { authority: 'account_automation' } }],
            ['nobody it knows', {}],
        ])('takes nothing from %s', async (_who, context) => {
            const { client } = createGuestClient(withMode(guest, 'read-only'), [written]);
            const publish = vi.fn(async () => undefined);
            client.bindOwnerRuntimeFactsPublisher(publish);
            expect(await tell(client, { ...mode('yolo'), actionChoices }, context)).toMatchObject({ ok: false });
            expect(publish).not.toHaveBeenCalled();
            expect(await modeAfterRefresh(client)).toBe('read-only');
        });

        it('hands their Off and Ask choices to its daemon, and says so when it can not', async () => {
            const { client } = createGuestClient(guest, []);
            expect(await tell(client, { actionChoices })).toMatchObject({ ok: false });
            const publish = vi.fn(async () => undefined);
            client.bindOwnerRuntimeFactsPublisher(publish);
            expect(await tell(client, { actionChoices })).toEqual({ ok: true });
            expect(publish.mock.calls).toEqual([[{ actionChoices }]]);
        });
    });
});
