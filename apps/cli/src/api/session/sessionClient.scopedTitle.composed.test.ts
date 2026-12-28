// Use the UI's native boundaries when exercising its Session store in the CLI runner.
import '../../../../ui/sources/dev/vitestSetup';
import { expect, it, onTestFinished, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { nameSessionAfterFirstMessage } from '@/agent/executionRuns/tasks/sessionTitle';
import type { SessionClientTransport } from '@/api/session/client/transport/sessionClientTransport';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { createMockSession } from '@/testkit/backends/sessionFixtures';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '../encryption';
import { ApiSessionClient } from './sessionClient';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { readSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { createSessionProviderInputOutcomeBinding } from '@happier-dev/agent-session-host/providerInputOutcome';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { isRestrictedRuntimeSessionPatchAllowed } from '../../../../server/sources/app/session/metadata/restrictedRuntimeSessionPatch';
import { projectSessionDisplayForRecipient } from '../../../../server/sources/app/session/metadata/sessionMetadataRecipientProjection';
import { createLegacyAccountEncryptionCurrentnessFixture } from '../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '../../../../ui/sources/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListRowFixture } from '../../../../ui/sources/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { storage } from '../../../../ui/sources/sync/domains/state/storage';
import { createSessionsDomain } from '../../../../ui/sources/sync/store/domains/sessions';
import { Encryption } from '../../../../ui/sources/sync/encryption/encryption';
import { fetchAndApplySessions } from '../../../../ui/sources/sync/engine/sessions/sessionSnapshot';
import { fetchAndApplySessionById } from '../../../../ui/sources/sync/engine/sessions/sessionById';
import { getSessionName } from '../../../../ui/sources/utils/sessions/sessionUtils';

const { readStoredCredentialsMock, fetchSessionByIdCompatMock } = vi.hoisted(() => ({
    readStoredCredentialsMock: vi.fn(),
    fetchSessionByIdCompatMock: vi.fn(),
}));

vi.mock('@/api/connection/createLoopbackReadinessProbe', () => ({
    createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
}));
vi.mock('@/persistence', async importOriginal => ({
    ...(await importOriginal<typeof import('@/persistence')>()),
    readStoredCredentials: readStoredCredentialsMock,
}));
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
    ...(await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>()),
    fetchSessionByIdCompat: fetchSessionByIdCompatMock,
}));

const SESSION_ID = 'sess-guest';
const SESSION_KEY = new Uint8Array(32).fill(9);
const MACHINE_BEARER = 'machine-bearer-of-m';
const DETAIL_PROOF = { 'x-happier-session-detail-proof': 'signed-for-sess-guest' };
const HOME_ID = 'srv_home_of_the_session';

it('saves the title of a restricted Session when the provider accepts a claimed first message without a sequence', async () => {
    const ownerSecret = new Uint8Array(32).fill(81);
    const accountId = 'starting-account';
    const birth = buildScopedSessionBirthMetadata('other-computer', { directory: { kind: 'path', path: '~' } });
    const owner = createSessionOwnerMetadataV1({ metadata: birth });
    if (!owner.ok) throw new Error('Expected owner metadata');
    const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret: ownerSecret }, ownerMetadata: owner.ownerMetadata,
        randomBytes: size => new Uint8Array(size).fill(84),
    });
    const shared = projectSessionSharedMetadataV1({ metadata: birth });
    const encoder = await Encryption.create(ownerSecret);
    const dataEncryptionKey = encodeBase64(await encoder.encryptEncryptionKey(SESSION_KEY, { suite: 'legacy', purpose: 'session' }));
    const viewer = createSessionOwnerViewerFixture(createSessionFixture({ id: SESSION_ID }));
    let homeRow = {
        ...createPlainSessionCurrentProjectionRecordFixture({ id: SESSION_ID, metadataVersion: 4, agentStateVersion: 2 }),
        viewer, encryptionMode: 'e2ee' as const, metadata: encodeBase64(encrypt(SESSION_KEY, 'dataKey', shared)),
        dataEncryptionKey, ownerMetadata, agentState: null,
    };
    function readOwnerRow() {
        const displayProjectionV1 = projectSessionDisplayForRecipient({
            session: { ...homeRow, accountId },
            recipient: { type: 'owner', accountId, accountMode: 'e2ee' },
        });
        return { ...homeRow, displayProjectionV1 };
    }
    fetchSessionByIdCompatMock.mockImplementation(async () => ({ ...readOwnerRow(), dataEncryptionKey: null }));
    const socket = createApiSessionSocketStub({
        connected: true,
        emitWithAck: (event, payload) => {
            if (event !== 'update-state') return resolveApiSessionSocketDefaultAck(event, payload);
            const request = payload as { sid: string; patch: unknown };
            expect(request.sid).toBe(SESSION_ID);
            const patch = SessionMetadataTuplePatchV1Schema.parse(request.patch);
            if (patch.mode !== 'owner' || !isRestrictedRuntimeSessionPatchAllowed('restricted_session', patch)
                || patch.sharedMetadata.ciphertext === null) {
                throw new Error('Expected an allowed Session-key write');
            }
            expect(patch.expectedOwnerMetadata).toEqual(homeRow.ownerMetadata);
            expect(patch.ownerMetadata).toEqual(homeRow.ownerMetadata);
            expect(patch.sharedMetadata.expectedVersion).toBe(homeRow.metadataVersion);
            const version = homeRow.metadataVersion + 1;
            homeRow = {
                ...homeRow, metadata: patch.sharedMetadata.ciphertext, metadataVersion: version,
                ...(patch.displayProjectionV1
                    ? { displayProjectionV1: { ...patch.displayProjectionV1, sourceMetadataVersion: version } }
                    : {}),
            };
            return {
                success: true, metadataLayoutVersion: 1, sharedMetadata: { version },
                agentState: { version: homeRow.agentStateVersion },
            };
        },
    });
    const runnerSocket = socket as unknown as ReturnType<SessionClientTransport['createSessionSocketTransport']>['socket'];
    const client = new ApiSessionClient(MACHINE_BEARER, createMockSession({
        id: SESSION_ID, encryptionMode: 'e2ee', encryptionKey: SESSION_KEY,
        encryptionVariant: 'dataKey', metadataLayoutVersion: 1, metadata: shared,
        metadataVersion: homeRow.metadataVersion, agentState: null, agentStateVersion: homeRow.agentStateVersion,
    }), {
        metadataAuthority: { kind: 'shared_editor' },
        transport: {
            serverId: HOME_ID, serverUrl: 'https://session-home.test', sessionDetailProof: DETAIL_PROOF,
            createSessionSocketTransport: () => ({ socket: runnerSocket, transport: createSocketTransportAdapter(runnerSocket) }),
        },
        getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
            features: {}, capabilities: { serverIdentity: { serverIdentityId: HOME_ID } },
        }) }),
    });
    onTestFinished(() => client.close());

    async function openBrowser() {
        let state = { ...storage.getInitialState(), profile: { ...storage.getInitialState().profile, id: accountId } };
        const domain = createSessionsDomain<typeof state>({
            get: () => state,
            set: update => { state = { ...state, ...(typeof update === 'function' ? update(state) : update) }; },
        });
        state = { ...state, ...domain };
        const encryption = await Encryption.create(ownerSecret);
        const sessionDataKeys = new Map<string, Uint8Array>();
        const readRow = (id: string) => state.sessionListRowsByServerId[HOME_ID]?.[id];
        const request = async (path: string) => {
            const url = new URL(path, 'https://session-home.test');
            const session = readOwnerRow();
            if (url.pathname === '/v2/sessions/active') return Response.json({ sessions: [] });
            if (url.pathname === '/v2/sessions') return Response.json({ sessions: [createCompactSessionListRowFixture(session)] });
            if (url.pathname === '/v2/sessions/read-batch') {
                return Response.json({ results: [{ sessionId: SESSION_ID, detail: { status: 200, body: { session } } }] });
            }
            return Response.json({ session });
        };
        const dependencies = { serverId: HOME_ID, credentials: { token: 'owner', secret: encodeBase64(ownerSecret) },
            encryption, sessionDataKeys, accountCurrentness: createLegacyAccountEncryptionCurrentnessFixture({ secret: ownerSecret }),
            request, getCurrentSessionListRenderable: readRow, applySessions: domain.applySessions, log: { log() {} } };
        return {
            name: () => getSessionName(readRow(SESSION_ID)!, HOME_ID, { snapshotOnly: true }),
            load: () => fetchAndApplySessions({
                ...dependencies, sessionListBackgroundHydrationMaxRows: 0,
                applySessionListRenderables: rows => domain.applyServerScopedSessionListRows(HOME_ID, rows, { source: 'ordinary', mode: 'replace' }),
                applySessionListRenderablePatches: patches => domain.applyServerScopedSessionListRowPatches(HOME_ID, patches),
            }),
            show: () => fetchAndApplySessionById({
                ...dependencies, sessionId: SESSION_ID, includeTurnsProjection: false,
                getExistingSession: id => state.sessions[id],
                applySessionListRows: entries => domain.applyServerScopedSessionListRows(
                    HOME_ID, entries.map(entry => entry.row), { source: 'rowOnly', mode: 'append' }),
            }),
        };
    }

    const firstBrowser = await openBrowser();
    await firstBrowser.load();
    expect((await firstBrowser.show()).ok).toBe(true);
    expect(firstBrowser.name()).toBe('~');
    expect(readSessionTitleInMetadata(client.getMetadataSnapshot())).toBeNull();

    const input = { text: 'Name this Session from its first message', localId: 'first-claimed-input' };
    const { messageQueue } = createPermissionModeQueueState({
        session: client, agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default',
    });
    const materialization = client as unknown as {
        materializationRuntime: { markPendingQueueMaterializedLocalId(localId: string): void };
    };
    // At the Pending delivery boundary Home has given the runner a claim, but no transcript sequence.
    materialization.materializationRuntime.markPendingQueueMaterializedLocalId(input.localId);
    messageQueue.push(input, { permissionMode: 'default' });
    onTestFinished(() => { messageQueue.close(); });
    const binding = createSessionProviderInputOutcomeBinding({ getTarget: () => client });
    const signal = new AbortController().signal;
    let ready = false;
    let write: Promise<void> | undefined;
    const sendTurnPrompt = vi.fn(async (_prompt: string, meta?: { localId?: string; userMessageSeq?: number | null }) => {
        if (!meta?.localId) throw new Error('Expected a local input identity');
        expect(meta.userMessageSeq ?? null).toBeNull();
        binding.observeProviderInputOutcome({ type: 'input-accepted', localInputId: meta.localId,
            userMessageSeq: null, delivery: { kind: 'newTurn', turnId: 'provider-turn' } });
    });
    await runPermissionModePromptLoop({
        providerName: 'Test Agent', agentMessageType: 'codex', explicitPermissionMode: undefined,
        session: client, messageQueue,
        permissionHandler: { setPermissionMode() {}, reset() {} },
        runtime: {
            beginTurnLifecycle() {}, sendTurnPrompt, async steerInFlightTurn() {}, async waitForTurnCompletion() {},
            subscribeRuntimeEvents: () => () => {}, async cancelTurn() {}, readSessionIdentity: () => ({ sessionId: SESSION_ID }),
            async updateSessionRuntimeConfig() {}, async resetOrDisposeRuntime() {},
            shouldResumeAfterPermissionModeChange: () => true,
        },
        createOverrideSynchronizer: () => ({ syncFromMetadata() {}, async flushPendingAfterStart() {} }),
        messageBuffer: new MessageBuffer(), shouldExit: () => ready, getAbortSignal: () => signal,
        keepAlive() {}, setThinking() {}, sendReady: () => { ready = true; }, currentPermissionModeUpdatedAt: 0,
        setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {}, formatPromptErrorMessage: String,
        registerProviderAcceptedEffect: binding.registerProviderAcceptedEffect,
        prepareAcceptedTitleInput: prompt => () => {
            write = nameSessionAfterFirstMessage({ session: client, userText: prompt.text, startedAt: 10 });
        },
    });
    expect(sendTurnPrompt).toHaveBeenCalledWith(input.text, expect.objectContaining({ localId: input.localId }));
    await write;

    const coldBrowser = await openBrowser();
    await coldBrowser.load();
    expect((await coldBrowser.show()).ok).toBe(true);
    expect(coldBrowser.name()).toBe(input.text);
    expect(readSessionTitleInMetadata(decrypt(SESSION_KEY, 'dataKey', decodeBase64(homeRow.metadata)))).toBe(input.text);
    expect(readStoredCredentialsMock).not.toHaveBeenCalled();

    await firstBrowser.load();
    expect((await firstBrowser.show()).ok).toBe(true);
    expect(firstBrowser.name()).toBe(input.text);
    const namedVersion = homeRow.metadataVersion;
    await client.updateMetadata(metadata => ({ ...metadata, botFace: { style: 'solid' } }));
    expect(homeRow.metadataVersion).toBe(namedVersion + 1);
    await coldBrowser.load();
    expect((await coldBrowser.show()).ok).toBe(true);
    expect(coldBrowser.name()).toBe(input.text);
});
