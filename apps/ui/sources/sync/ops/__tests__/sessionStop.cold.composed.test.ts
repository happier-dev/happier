import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createAccountScopedCryptoMaterialSnapshotV1, type AccountScopedCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionDisplayV1, sealSessionOwnerDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import tweetnacl from 'tweetnacl';

// Native dialog boundary: the person confirms Delete; Action admission stays real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true, spies: { show: config => {
    const props = config.props as { onAnswer(confirmed: boolean): void };
    queueMicrotask(() => props.onAnswer(true));
    return 'stop-delete-review';
} } }).module);

// Keep Account admission, key hydration, Sync, store and Stop real below HTTP/Socket.IO.
const boundary = await (await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')).installSessionOpsNetworkBoundary();
const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
const { socketRpcCodec } = await import('@happier-dev/sync-client');
const { createDefaultActionExecutor } = await import('../actions/defaultActionExecutor');
const { resolveSessionStopFailureMessage } = await import('@/components/sessions/sessionStopArchiveFlow');
const { storage } = await import('@/sync/domains/state/storage');
const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const initial = storage.getState();
beforeEach(async () => { boundary.resetRequests(); await loadSyncSingletonForTests(); });
afterEach(() => { storage.setState(initial, true); });
afterAll(async () => { await resetServerReachabilitySupervisors(); await boundary.dispose(); });

describe('cold Workflow Session Stop composition', () => {
    it('refuses explicit Stop for an unopened observation-only Cloud Session before writing a hold', async () => {
        const sessionId = 'cold-cloud-stop';
        const home = await boundary.addHome('https://cold-cloud-stop.example', 'cold-cloud-stop-owner');
        const persistence = createSessionMetadataHttpBoundary(() => ({}));
        const record = createPlainSessionCurrentProjectionRecordFixture({
            id: sessionId,
            active: true,
            metadata: {
                ...createSessionFixture().metadata!,
                runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer', appServerTransport: 'cloud' } },
            },
        });
        persistence.replaceSession(sessionId, { ...record, agentState: JSON.stringify({
            controlledByUser: false, capabilities: { explicitTurnCancellationSupported: false },
        }) });
        boundary.setHttpResponder(async (input, init) => persistence.handle(input, init));
        boundary.respond('stop-session', { status: 'stopped' });
        expect(storage.getState().sessions[sessionId]).toBeUndefined();

        const result = await createDefaultActionExecutor().execute('session.stop', { sessionId }, {
            serverId: home.id, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        });

        expect(persistence.writes).toEqual([]);
        expect(boundary.requests.map(request => request.method)).toEqual([]);
        expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    });

    it('reviews Cloud Delete with observer cleanup and no explicit Stop hold', async () => {
        const sessionId = 'cold-cloud-delete';
        const accountId = 'cold-cloud-delete-owner';
        const home = await boundary.addHome('https://cold-cloud-delete.example', accountId);
        const persistence = createSessionMetadataHttpBoundary(() => ({}));
        persistence.replaceSession(sessionId, createPlainSessionCurrentProjectionRecordFixture({
            id: sessionId,
            active: true,
            metadata: {
                ...createSessionFixture().metadata!,
                runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { source: 'cloud' } },
            },
        }));
        const machineFixture = createMachineFixture({
            id: 'machine-1', active: false, activeAt: Date.now(), presenceProtocolVersion: 1,
        });
        const machine = createPlainMachineRowFixture({ id: 'machine-1', accountId, machine: machineFixture });
        let deleteAttempts = 0;
        boundary.setHttpResponder(async (input, init) => {
            if (init?.method === 'DELETE') {
                deleteAttempts += 1;
                return deleteAttempts === 1
                    ? Response.json({ error: 'Session is active' }, { status: 409 })
                    : Response.json({ success: true });
            }
            const path = new URL(String(input)).pathname;
            if (path === '/v1/machines') return Response.json([machine]);
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, () => machine);
            }
            if (path === '/v1/machines/machine-1') return Response.json({ machine });
            return persistence.handle(input, init);
        });
        boundary.respond('stop-session', { status: 'stopped' });
        await publishMachineInventoryForTest({ serverId: home.id, accountId }, [machineFixture]);

        const result = await createDefaultActionExecutor().execute('session.delete', { sessionId }, {
            serverId: home.id, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        });

        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { success: true } });
        expect(boundary.requests.filter(request => request.method === 'stop-session').map(request => request.targetId)).toEqual(['machine-1']);
        expect(deleteAttempts).toBe(2);
        expect(persistence.writes).toEqual([]);
    });

    it.each([
        { holdStatus: 200, refused: false }, { holdStatus: 500, refused: false }, { holdStatus: 200, refused: true },
    ])('stops the person\'s own Session after its Machine was taken away (hold answer $holdStatus, refused=$refused)', async ({ holdStatus, refused }) => {
        const sessionId = `own-session-on-a-withdrawn-machine-${holdStatus}-${refused}`;
        const accountId = 'former-machine-guest';
        const home = await boundary.addHome(`https://withdrawn-machine-stop-${holdStatus}-${refused}.example`, accountId);
        const persistence = createSessionMetadataHttpBoundary(() => ({}));
        persistence.replaceSession(sessionId, createPlainSessionCurrentProjectionRecordFixture({
            id: sessionId, active: true, metadata: createSessionFixture().metadata!,
        }));
        boundary.setHttpResponder(async (input, init) => {
            // The Home answers for a Machine this person lost exactly as for one that never existed.
            const path = new URL(String(input)).pathname;
            if (path === '/v1/machines') return Response.json([]);
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, () => null);
            if (path.startsWith('/v1/machines/')) return Response.json({ error: 'Machine not found' }, { status: 404 });
            if (init?.method === 'PATCH' && holdStatus !== 200) return Response.json({ error: 'Failed to update session' }, { status: holdStatus });
            return persistence.handle(input, init);
        });
        boundary.setRpcAckResponder(async request => {
            const decoded = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, request.payload, `${request.targetId}:${request.method}`);
            return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' },
                refused ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } : { status: 'stopped' }, decoded.callId) };
        });

        const result = await createDefaultActionExecutor().execute('session.stop', { sessionId }, {
            serverId: home.id, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        });

        if (refused) {
            // Nothing will stop, so the person is told at once and in a sentence, never asked to wait.
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
            const failure = result as Extract<typeof result, { ok: false }>;
            expect(resolveSessionStopFailureMessage({ success: false, message: failure.error, code: failure.errorCode }, 'Failed to stop session'))
                .toBe('Failed to stop session');
        } else if (holdStatus === 200) {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { sessionId, stopped: true, success: true } });
        } else {
            // The Stop's own result stays beside the hold problem: the Session stopped, only the hold wasn't saved.
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'session_metadata_update_failed',
                details: { sessionId, stopped: true, holdRecorded: false, holdFailure: 'session_metadata_update_failed' } });
        }
        // It names the Session and nothing else: this client holds no key for the Machine any more.
        expect(boundary.requests.map(({ targetId, method, payload }) => ({ targetId, method, payload })))
            .toEqual([{ targetId: 'machine-1', method: 'stop-session', payload: { sessionId } }]);
    });

    it.each((['plain', 'legacy', 'dataKey'] as const).flatMap(kind => [
        { kind, unavailable: false }, { kind, unavailable: true },
    ]))('settles an unopened Workflow Session ($kind, unavailable=$unavailable)', async ({ kind, unavailable }) => {
        const mode = kind === 'plain' ? 'plain' : 'e2ee';
        const sessionId = `cold-workflow-${kind}`;
        const accountId = `cold-stop-${kind}`;
        const secret = new Uint8Array(32).fill(17);
        const publicKey = tweetnacl.box.keyPair.fromSecretKey(secret).publicKey;
        const material: AccountScopedCryptoMaterial = kind === 'dataKey'
            ? { type: 'dataKey', machineKey: secret } : { type: 'legacy', secret };
        const token = createAccountTokenForTests(accountId);
        const credentials: AuthCredentials = kind === 'plain' ? { token } : kind === 'legacy'
            ? { token, secret: encodeBase64(secret, 'base64url') }
            : { token, encryption: { publicKey: encodeBase64(publicKey, 'base64'), machineKey: encodeBase64(secret, 'base64') } };
        const home = await boundary.addHome(`https://cold-stop-${kind}.example`, accountId, {
            credentials, encryptionMode: mode, serverIdentityId: `cold-stop-home-${kind}`,
        });
        const persistence = createSessionMetadataHttpBoundary(() => ({}));
        const sourceMetadata = createSessionFixture().metadata!;
        const agentState = { controlledByUser: true, requests: {}, completedRequests: {} };
        const plain = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata: sourceMetadata });
        const record = { ...plain, agentState: JSON.stringify(agentState), origin: { kind: 'run_step' as const, runId: 'cold-workflow-run' } };
        const author = mode === 'e2ee' ? await createEncryptionFromAuthCredentials(credentials) : null;
        const dataKey = new Uint8Array(32).fill(23);
        if (author) {
            author.configureNativeCryptoWorker({ routing: { mode: 'off' } });
            await author.initializeSessions(new Map([[sessionId, dataKey]]));
            await author.initializeMachines(new Map([['machine-1', dataKey]]));
            const owner = createSessionOwnerMetadataV1({ metadata: sourceMetadata });
            if (!owner.ok) throw new Error('Expected canonical owner metadata');
            const sharedMetadata = projectSessionSharedMetadataV1({ metadata: sourceMetadata, agentState });
            const sessionCipher = author.getSessionEncryption(sessionId)!;
            const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata });
            const sharedDisplay = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee',
                display: display.shared, encryptPayload: payload => sessionCipher.encryptRaw(payload) });
            const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
            const ownerDisplay = sealSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', display: display.owner!,
                material, writePolicy, randomBytes: length => new Uint8Array(length).fill(5) });
            if (!sharedDisplay.ok || !ownerDisplay.ok) throw new Error('Expected canonical Session display projection');
            const encrypted = SessionCurrentProjectionRecordV1Schema.parse({ ...record, encryptionMode: mode,
                metadata: await sessionCipher.encryptRaw(sharedMetadata),
                agentState: await sessionCipher.encryptRaw(agentState),
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy, material,
                    ownerMetadata: owner.ownerMetadata, randomBytes: length => new Uint8Array(length).fill(3) }),
                displayProjectionV1: { v: 1, metadataLayoutVersion: 1, sourceMetadataVersion: record.metadataVersion,
                    shared: sharedDisplay.envelope, owner: ownerDisplay.envelope },
                dataEncryptionKey: encodeBase64(await author.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }), 'base64'),
            });
            persistence.replaceSession(sessionId, encrypted);
        } else persistence.replaceSession(sessionId, record);
        const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material,
            ...(kind === 'dataKey' ? { dataKeyPublicKey: publicKey } : {}) });
        const machineFixture = createMachineFixture({
            id: 'machine-1', active: !unavailable, activeAt: Date.now(), presenceProtocolVersion: 1,
        });
        const machine = createPlainMachineRowFixture({ id: 'machine-1', accountId, machine: machineFixture });
        const machineCipher = author?.getMachineEncryption('machine-1');
        const encryptedMachine = author && machineCipher ? {
            ...machine,
            metadata: await machineCipher.encryptMetadata(createMachineFixture().metadata!),
            dataEncryptionKey: encodeBase64(await author.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }), 'base64'),
            access: { ...machine.access, resourceMode: 'e2ee' as const },
        } : machine;
        boundary.setHttpResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (init?.method === 'DELETE') return Response.json({ error: 'Session is active' }, { status: 409 });
            if (path === '/v1/machines') return Response.json([encryptedMachine]);
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, () => encryptedMachine);
            }
            if (path === '/v1/machines/machine-1') return Response.json({ machine: encryptedMachine });
            if (mode === 'e2ee' && new URL(String(input)).pathname === '/v1/account/encryption/currentness') {
                return Response.json({ mode, version: 1, signingKeyFingerprint: 'signing',
                    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
                    updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } });
            }
            return persistence.handle(input, init);
        });
        if (!unavailable) boundary.setRpcAckResponder(async request => {
            expect(request).toMatchObject({ targetId: 'machine-1', method: 'stop-session' });
            const transport = machineCipher ? { mode: 'e2ee' as const, cipher: machineCipher } : { mode: 'plain' as const };
            const decoded = await socketRpcCodec.decodeRequestParams(transport, request.payload, `${request.targetId}:${request.method}`);
            return { ok: true, result: await socketRpcCodec.encodeResponse(transport, { status: 'stopped' }, decoded.callId) };
        });
        const foreign = createSessionFixture({ id: 'foreign-session', serverId: 'foreign-home',
            metadata: { path: '/foreign', host: 'foreign', machineId: 'foreign-machine' } });
        storage.setState({ sessions: { [foreign.id]: foreign }, sessionListRowsByServerId: { [home.id]: { [sessionId]: createSessionListRenderableSessionFixture({
            id: sessionId, serverId: home.id, active: true, encryptionMode: mode, metadataLayoutVersion: 1, metadata: null,
        }) } } });
        if (unavailable) await publishMachineInventoryForTest({ serverId: home.id, accountId }, [machineFixture]);
        expect(storage.getState().sessions[sessionId]).toBeUndefined();

        const result = await createDefaultActionExecutor().execute(unavailable ? 'session.delete' : 'session.stop', { sessionId }, {
            serverId: home.id, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        });
        if (unavailable) {
            expect(result).toMatchObject({ ok: false, errorCode: 'session_stop_control_unavailable',
                details: { sessionId, recovery: 'retry_when_runtime_available' } });
            expect(boundary.httpRequests.filter(request => request.method === 'DELETE')).toHaveLength(1);
        } else expect(result, JSON.stringify({ result, rpc: boundary.requests.map(({ method, targetId }) => ({ method, targetId })) }))
            .toMatchObject({ ok: true, result: { sessionId, stopped: true } });
        expect(persistence.writes).toEqual([sessionId]);
        if (!unavailable) expect(boundary.requests.filter(request => request.method === 'stop-session').map(request => request.targetId)).toEqual(['machine-1']);
        // The operation's hydrated snapshot must not open or retain a detail view.
        expect(storage.getState().sessions[sessionId]).toBeUndefined();
        expect(storage.getState().sessions[foreign.id]).toBe(foreign);
        const stored = await persistence.handle(`https://cold-stop-${kind}.example/v2/sessions/${sessionId}`)!.json();
        const persisted = SessionCurrentProjectionRecordV1Schema.parse(stored.session);
        const opened = openSessionOwnerMetadataEnvelopeV1({ envelope: persisted.ownerMetadata,
            accountMode: mode, material: mode === 'e2ee' ? material : null });
        expect(opened).toMatchObject({ ok: true, ownerMetadata: { runtime: {
            sessionExplicitStopV1: { v: 1, cause: 'explicit_stop' },
        } } });
    });
});
