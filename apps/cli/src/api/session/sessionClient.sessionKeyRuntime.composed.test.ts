import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { nameSessionAfterFirstMessage } from '@/agent/executionRuns/tasks/sessionTitle';
import { initializeBackendRunSession } from '@/agent/runtime/initializeBackendRunSession';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { readOrCreateInstallationIdentitySync } from '@/daemon/identity/store';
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

    async function startSession(client: ApiSessionClient, metadata: ReturnType<typeof createTestMetadata>) {
        const state = { controlledByUser: false };
        await initializeBackendRunSession({
            api: { sessionSyncClient: () => client }, existingSessionId: SESSION_ID,
            sessionAttachSecret: { encryptionMode: 'plain', snapshot: { metadata, metadataVersion: 4, agentState: state, agentStateVersion: 2,
                sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } } },
            metadata, state, uiLogPrefix: '[Test]', startupMetadataOverrides: { permissionModeOverride: null },
        }, {
            reportSessionToDaemonIfRunningFn: async () => undefined,
            persistTerminalAttachmentInfoIfNeededFn: async () => undefined,
            sendTerminalFallbackMessageIfNeededFn: () => undefined,
        });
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
            installationPrivateKey: decodeBase64(readOrCreateInstallationIdentitySync().privateKey, 'base64url') });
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

    it.each([
        { start: 'new', stored: undefined, homeKnown: true },
        { start: 'resumed after another installation ran it', homeKnown: true, stored: deriveSessionGitIdentityKeyV1({
            homeId: HOME_ID, sessionId: SESSION_ID, installationPrivateKey: new Uint8Array(64).fill(3) }) },
        { start: 'started before the Home id is known', stored: undefined, homeKnown: false },
    ])("carries that key in the owner's first write when the Home id is known: $start", async ({ stored, homeKnown }) => {
        const gitIdentityKeyV1 = deriveSessionGitIdentityKeyV1({ homeId: HOME_ID, sessionId: SESSION_ID,
            installationPrivateKey: decodeBase64(readOrCreateInstallationIdentitySync().privateKey, 'base64url') });
        const metadata = createTestMetadata({ path: '/repo', startedBy: 'daemon', ...(stored ? { gitIdentityKeyV1: stored } : {}) });
        const session = createPlainSessionFixture({ id: SESSION_ID, metadataLayoutVersion: 1, metadataVersion: 4,
            agentStateVersion: 2, metadata });
        let raw: Record<string, unknown> = { ...session, metadata: JSON.stringify({ v: 1, ...(stored ? { gitIdentityKeyV1: stored } : {}) }),
            ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/repo' } } }, agentState: null, dataEncryptionKey: null };
        fetchSessionByIdCompatMock.mockImplementation(async () => raw);
        const sharedWrites: Array<Record<string, unknown>> = [];
        patchSessionMetadataEnvelopeTupleMock.mockImplementation(async ({ patch: request }) => {
            const patch = SessionMetadataTuplePatchV1Schema.parse(request);
            if (patch.mode !== 'owner') throw new Error('expected an owner-tuple patch');
            sharedWrites.push(JSON.parse(patch.sharedMetadata.ciphertext ?? '{}'));
            raw = { ...raw, metadata: patch.sharedMetadata.ciphertext, metadataVersion: patch.sharedMetadata.expectedVersion + 1,
                ownerMetadata: patch.ownerMetadata, agentState: patch.agentState.ciphertext,
                agentStateVersion: patch.agentState.expectedVersion + 1 };
            return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: raw.metadataVersion },
                agentState: { version: raw.agentStateVersion } };
        });
        mockIo.mockImplementation(() => createApiSessionSocketStub({ connected: true }));
        let homeId = homeKnown ? HOME_ID : null;
        const credentials = { token: 'owner-token', encryption: null };
        const client = createTestApiSessionClient(ApiSessionClient, credentials.token, session, {
            metadataAuthority: { kind: 'owner', credentials },
            getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                capabilities: homeId ? { serverIdentity: { serverIdentityId: homeId } } : {} }) }),
        });
        clients.add(client);

        await startSession(client, metadata);
        expect(sharedWrites.map(write => write.gitIdentityKeyV1)).toEqual([homeKnown ? gitIdentityKeyV1 : undefined]);

        homeId = HOME_ID;
        await client.publishGitIdentityKey();
        expect(sharedWrites.map(write => write.gitIdentityKeyV1)).toEqual(homeKnown ? [gitIdentityKeyV1] : [undefined, gitIdentityKeyV1]);
    });

    it.each(cases)('keeps the shared write of that key when the start holds no owner key, for $name', async guest => {
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, [
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 5 }, agentState: { version: 2 } },
        ]);
        await startSession(client, createTestMetadata({ path: '/repo', startedBy: 'daemon' }));
        expect(tuplePatches()).toEqual([]);
        await client.publishGitIdentityKey();
        expect(tuplePatches()).toHaveLength(1);
        expect(guest.openAgentState(tuplePatches()[0]!.sharedMetadata.ciphertext ?? '')).toHaveProperty('gitIdentityKeyV1');
        expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
    });

    it('keeps the name the person gave the Session themselves', async () => {
        const guest = cases[0]!;
        fetchSessionByIdCompatMock.mockResolvedValue(guest.raw({ metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, []);
        await nameSessionAfterFirstMessage({ session: client, userText: 'Fix the build', startedAt: 10 });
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

    it('refreshes through the admitted Session read after a version conflict', async () => {
        const guest = cases[0]!;
        // Another writer commits between the first read and the commit.
        let conflicted = false;
        fetchSessionByIdCompatMock.mockImplementation(async () => guest.raw(conflicted
            ? { metadataVersion: 5, agentStateVersion: 3 } : { metadataVersion: 4, agentStateVersion: 2 }));
        const { client, tuplePatches } = createGuestClient(guest, [
            () => {
                conflicted = true;
                return { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
                    sharedMetadata: { version: 5 }, agentState: { version: 3 } };
            },
            { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 6 }, agentState: { version: 4 } },
        ]);

        await client.updateAgentState((state) => ({ ...state, thinking: true } as never));

        const expected = tuplePatches().map(patch => patch.mode === 'owner'
            ? [patch.sharedMetadata.expectedVersion, patch.agentState.expectedVersion] : patch.mode);
        expect(expected).toEqual([[4, 2], [5, 3]]);
        expect(patchSessionMetadataEnvelopeTupleMock).not.toHaveBeenCalled();
        expect(readStoredCredentialsMock).not.toHaveBeenCalled();
    });
});
