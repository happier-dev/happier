import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectSocketRpcTargetAcknowledgementV1 } from '@happier-dev/protocol/rpc/socket';
import { buildApprovalExecutionOriginV1, createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { computeExternalActionRequestEnvelopeDigestV1, signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ApprovalRequestV2Schema, buildApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { registerApprovalRpcHandlers } from '@/rpc/handlers/approvals';
import { resolveSessionRpcContent } from '@/session/transport/rpc/sessionRpc';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { configuration } from '@/configuration';
import { encodeStoredCredentials, type StoredCredentials } from '@/persistence';
import { createMachineContentCodec } from './machine/machineStoredContent';
import { encodeBase64, libsodiumEncryptForPublicKey, libsodiumPublicKeyFromSecretKey } from './encryption';
import { resolveServerHttpBaseUrl } from './client/serverHttpBaseUrl';
import { ApiMachineClient } from './apiMachine';
import type { RpcHandlerManager } from './rpc/RpcHandlerManager';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { admitRequesterSessionBootstrap, createRequesterSessionRuntimeContextResolver, releaseUnretainedRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import type { TrackedSession } from '@/daemon/types';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const boundary = vi.hoisted(() => ({ credentials: null as StoredCredentials | null,
    identity: null as import('@happier-dev/protocol').MachineInstallationIdentityV1 | null }));
// Only persisted identity/credentials and Home/socket network boundaries are substituted.
vi.mock('socket.io-client', () => ({ io: () => createApiSessionSocketStub() }));
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(),
    readStoredCredentialsForServerId: async () => boundary.credentials }));
vi.mock('@/daemon/identity/store', async original => ({ ...await original<typeof import('@/daemon/identity/store')>(),
    readInstallationIdentityIfExistsSync: () => boundary.identity }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.credentials = null; boundary.identity = null; });

it.each(['plain', 'e2ee'] as const)('uses retained guest custody for shared Browser RPC in a %s Session without a custodian Session grant', async mode => {
    const pair = tweetnacl.sign.keyPair();
    boundary.identity = { version: 1, installationId: '11111111-1111-4111-8111-111111111111', createdAt: 1,
        publicKey: Buffer.from(pair.publicKey).toString('base64url'), privateKey: Buffer.from(pair.secretKey).toString('base64url') };
    const token = (sub: string) => `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.fixture`;
    boundary.credentials = { token: token('custodian'), encryption: null };
    const seed = new Uint8Array(32).fill(3), sessionKey = new Uint8Array(32).fill(9);
    const publicKey = libsodiumPublicKeyFromSecretKey(seed);
    const guest: StoredCredentials = { token: token('guest'), encryption: mode === 'plain' ? null
        : { type: 'dataKey', machineKey: seed, publicKey } };
    const sealedKey = libsodiumEncryptForPublicKey(sessionKey, publicKey);
    const bundle = new Uint8Array(sealedKey.length + 1); bundle.set(sealedKey, 1);
    const codec = createMachineContentCodec(mode === 'plain' ? { encryptionMode: 'plain' }
        : { encryptionKey: sessionKey, encryptionVariant: 'dataKey' });
    const content: SocketRpcContent = codec.mode === 'plain' ? { mode: 'plain' } : { mode: 'e2ee', cipher: {
        encryptRaw: async value => codec.encodeRpc(value), decryptRaw: async value => codec.decodeRpc(value) } };
    const sessionId = 'c' + '7'.repeat(24), machineId = 'machine';
    const sessionReaders: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        const path = new URL(String(url)).pathname;
        const requester = options?.headers?.Authorization === `Bearer ${guest.token}`;
        if (path === `/v2/sessions/${sessionId}`) {
            sessionReaders.push(requester ? 'guest' : 'custodian');
            if (!requester) return { status: 404, data: { error: 'not_found' } };
            return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, active: true, share: null,
                encryptionMode: mode, metadata: codec.encodeStored({ machineId, path: '/repo' }),
                dataEncryptionKey: mode === 'plain' ? null : encodeBase64(bundle) }) } };
        }
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
            mode: requester ? mode : 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: requester ? mode : 'plain', updatedAt: 1 } };
        if (path === '/v2/account/settings') return { status: 200, data: requester && mode === 'e2ee'
            ? { content: null, version: 0 } : { content: { t: 'plain', v: {} }, version: 1 } };
        if (path.endsWith('/profile')) return { status: 200, data: { id: requester ? 'guest' : 'custodian', settings: null, settingsVersion: 0 } };
        throw new Error(`Unexpected Home read ${path}`);
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: 'srv_browser_home' } } }), { status: 200 })));
    const directory = await mkdtemp(join(tmpdir(), 'requester-browser-'));
    const serverId = configuration.activeServerId, serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const trackedSessions = new Map<SessionTrackingKey, TrackedSession>(), registry = new ConnectedServiceRuntimeRegistry();
    let runtime: Awaited<ReturnType<typeof createRequesterSessionRuntimeContext>> = null;
    const host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: directory, activeServerDir: directory,
        serverId, serverHttpBaseUrl, machineId, custodianAccountId: 'custodian', credentials: boundary.credentials,
        connectedServicesMaterializationBaseDir: join(directory, 'materialized'), registry, trackedSessions,
        getRequester: () => runtime, resolveQualifiedConnectedAccountV4Support: () => 'indeterminate' });
    onTestFinished(async () => { await runtime?.dispose(); await host.dispose(); await rm(directory, { recursive: true, force: true }); });
    const bootstrap = await admitRequesterSessionBootstrap({ bootstrap: { v: 1, disposition: 'ordinary_requester', credentials: encodeStoredCredentials(guest) },
        provenRequest: { request: null }, existingSessionId: sessionId, boundary: { serverId, serverHttpBaseUrl, happyHomeDir: directory }, context: {
            signal: new AbortController().signal, machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'custodian', machineId,
                installationId: boundary.identity.installationId, role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true } });
    if (!bootstrap) throw new Error('Requester bootstrap was not admitted');
    runtime = await createRequesterSessionRuntimeContext({ bootstrap: bootstrap.admitted, providerAccountUsageStore: createProviderAccountUsageStore(),
        activeServerDir: directory, connectedServicesMaterializationBaseDir: join(directory, 'materialized'), resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
        coordinatorInput: { machineId, machineIdProvider: () => machineId, runtimeId: 'browser-runtime', happyHomeDir: directory,
            logger: { debug() {}, info() {}, warn() {} }, processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
            trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
            connectedServiceAuthGroupPreTurnSwitchCoordinator: host.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator } });
    if (!runtime) throw new Error('Requester runtime was not retained');
    trackedSessions.set(legacyPidSessionTrackingKey(process.pid), { trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
        requesterWorkAttributionV1: runtime.bootstrap.attribution, requesterSessionRuntimeContext: runtime });
    const resolve = createRequesterSessionRuntimeContextResolver({ trackedSessions, getCreateRuntime: () => null, recoverBootstrap: async () => null });
    let releases = 0;
    const client = new ApiMachineClient(boundary.credentials.token, { id: machineId, encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined, { requesterSessionRuntime: {
            serverId, resolve, release: async context => { releases++; await releaseUnretainedRequesterSessionRuntimeContext(context,
                [...trackedSessions.values()].map(tracked => tracked.requesterSessionRuntimeContext)); } },
        // The guest's running Session answers for its own key.
        readLiveSessionRpcEncryption: async ({ requesterBootstrap }) => requesterBootstrap !== bootstrap.admitted ? 'not_local'
            : mode === 'plain' ? { mode } : { mode, ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' } } });
    onTestFinished(() => client.shutdown());
    const manager = Reflect.get(client, 'rpcHandlerManager') as RpcHandlerManager;
    manager.registerHandler(RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT, input => input);
    const access = { kind: 'session.browser' as const, sessionId, actorAccountId: 'viewer', custodianAccountId: 'custodian', machineId,
        installationId: boundary.identity.installationId, effectiveAccess: { v: 1 as const, level: 'view' as const,
            sources: [{ kind: 'direct' as const, shareId: 'share' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: false,
                grants: [{ accessLevel: 'view', canApprovePermissions: false }] }) } };
    const callId = '71'.repeat(16), input = { protocolVersion: 1, machineId, streamFamily: 'browser.streamed', sourceId: 'browser-source' };
    sessionReaders.length = 0;
    const params = await socketRpcCodec.encodeParams(content, input, { method: `${sessionId}:${RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT}`, callId });
    const response = await manager.handleRequest({ method: `${machineId}:${RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT}`,
        params, authorization: access, callerAuthority: 'present_user' }, undefined, 'authenticated_home_socket');
    expect(await socketRpcCodec.decodeResult(content, { ok: true, result: response }, callId)).toEqual(input);
    expect(sessionReaders).toEqual(['guest']);
    expect(releases).toBe(1);
});

it.each([
    { local: 'not_local', browser: undefined, decision: undefined, dataEncryptionKey: null },
    { local: 'unavailable', browser: undefined, decision: undefined, dataEncryptionKey: null },
    { local: 'plain', browser: 'plain', decision: 'plain', dataEncryptionKey: null },
    { local: 'e2ee', browser: 'e2ee', decision: 'e2ee', dataEncryptionKey: null },
    { local: 'e2ee', browser: 'e2ee', decision: 'e2ee', dataEncryptionKey: 'fixture-envelope' },
    { local: 'plain', browser: undefined, decision: undefined, dataEncryptionKey: 'fixture-envelope' },
] as const)('uses the admitted local content mode for Browser and decisions ($local, envelope $dataEncryptionKey)', async scenario => {
    const pair = tweetnacl.sign.keyPair();
    boundary.identity = { version: 1, installationId: '11111111-1111-4111-8111-111111111111', createdAt: 1,
        publicKey: Buffer.from(pair.publicKey).toString('base64url'), privateKey: Buffer.from(pair.secretKey).toString('base64url') };
    boundary.credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.fixture`,
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } };
    const sessionId = 'c' + '8'.repeat(24), machineId = 'machine';
    const homeReads: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: 'srv_browser_home' } } }), { status: 200 })));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        homeReads.push(path);
        if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
            id: sessionId, active: false, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: '/repo' }), dataEncryptionKey: scenario.dataEncryptionKey,
        }) } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
            mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        throw new Error(`Unexpected Home read ${path}`);
    });
    const runnerReads: string[] = [];
    const client = new ApiMachineClient(boundary.credentials.token, { id: machineId, encryptionMode: 'e2ee',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        encryptionKey: new Uint8Array(32).fill(8), encryptionVariant: 'legacy',
    }, undefined, {
        readLiveSessionRpcEncryption: async ({ sessionId: id }) => {
            runnerReads.push(id);
            expect(id).toBe(sessionId);
            if (scenario.local === 'not_local') return 'not_local';
            if (scenario.local === 'unavailable') return null;
            if (scenario.local === 'plain') return { mode: 'plain' };
            return { mode: 'e2ee', ctx: { encryptionKey: new Uint8Array(32).fill(5), encryptionVariant: 'legacy' } };
        },
    });
    onTestFinished(() => client.shutdown());
    const manager = Reflect.get(client, 'rpcHandlerManager') as RpcHandlerManager;
    const resolveBrowser = Reflect.get(manager, 'resolveSessionBrowserContent');
    const resolveDecision = Reflect.get(manager, 'resolveSessionDecisionContext');
    const authorization = { sessionId, authentication: {} };
    const signal = new AbortController().signal;
    const browser = await resolveBrowser({ authorization, signal });
    const decision = await resolveDecision({ authorization, signal });
    expect(homeReads).toContain(`/v2/sessions/${sessionId}`);
    expect(runnerReads).toEqual([sessionId, sessionId]);
    if (scenario.local === 'not_local' || scenario.local === 'unavailable') {
        const method = RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT;
        manager.registerHandler(method, () => { throw new Error('Browser without live context must not reach the handler'); });
        const callId = '72'.repeat(16);
        const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, {}, { method: `${sessionId}:${method}`, callId });
        const refusal = await manager.handleRequest({ method: `${machineId}:${method}`, params, callerAuthority: 'present_user',
            authorization: { kind: 'session.browser', sessionId, actorAccountId: 'custodian', custodianAccountId: 'custodian',
                machineId, installationId: boundary.identity.installationId, effectiveAccess: { v: 1, level: 'owner',
                    sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } },
        }, undefined, 'authenticated_home_socket');
        expect(refusal).toMatchObject({ errorCode: scenario.local === 'not_local' ? 'session_not_running' : 'RPC_UPDATE_REQUIRED' });
    } else {
        expect(browser?.mode).toBe(scenario.browser);
    }
    if (scenario.local === 'not_local') {
        expect(decision).toEqual({ errorCode: 'session_not_running' });
    } else {
        expect(decision?.content.mode).toBe(scenario.decision);
    }
});

it.each([
    { name: 'the Session key its owner named', named: true, sealed: 'session', local: 'not_local', answers: 'session' },
    { name: 'a key somebody sealed to the Account', named: true, sealed: 'other', local: 'running', answers: 'session' },
    { name: 'a key somebody sealed to the Account', named: true, sealed: 'other', local: 'not_local', answers: 'session_not_running' },
    { name: 'a key somebody sealed to the Account', named: true, sealed: 'other', local: 'unavailable', answers: null },
    { name: 'a key an older owner record does not name', named: false, sealed: 'other', local: 'running', answers: 'session' },
    { name: 'a key an older owner record does not name', named: false, sealed: 'session', local: 'not_local', answers: 'session_not_running' },
    { name: 'a key an owner record repeats without naming the Session', named: 'without id', sealed: 'other', local: 'not_local', answers: 'session_not_running' },
    { name: 'a key named only in a readable owner record', named: 'readable', sealed: 'other', local: 'not_local', answers: 'session_not_running' },
] as const)('answers with the key of the Session itself when Home serves $name ($local)', async scenario => {
    const machineKey = new Uint8Array(32).fill(3), sessionKey = new Uint8Array(32).fill(5), otherKey = new Uint8Array(32).fill(7);
    const publicKey = libsodiumPublicKeyFromSecretKey(machineKey);
    const pair = tweetnacl.sign.keyPair();
    boundary.identity = { version: 1, installationId: '11111111-1111-4111-8111-111111111111', createdAt: 1,
        publicKey: Buffer.from(pair.publicKey).toString('base64url'), privateKey: Buffer.from(pair.secretKey).toString('base64url') };
    boundary.credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.fixture`,
        encryption: { type: 'dataKey', machineKey, publicKey } };
    const sessionId = 'c' + '6'.repeat(24), machineId = 'machine';
    const served = scenario.sealed === 'session' ? sessionKey : otherKey;
    const envelope = Buffer.concat([Buffer.alloc(1), libsodiumEncryptForPublicKey(served, publicKey)]);
    const { sessionId: namedId, ...digest } = nameSessionInOwnerMetadataV1(sessionId, scenario.named === true ? sessionKey : otherKey);
    const named = { v: 1 as const, ...(scenario.named ? digest : {}), ...(scenario.named && scenario.named !== 'without id' ? { sessionId: namedId } : {}) };
    const ownerMetadata = scenario.named === 'readable' ? { t: 'plain' as const, v: named } : sealSessionOwnerMetadataEnvelopeV1({
        material: { type: 'dataKey', machineKey }, ownerMetadata: named, randomBytes: tweetnacl.randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: 'srv_browser_home' } } }), { status: 200 })));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
            id: sessionId, active: true, encryptionMode: 'e2ee', metadataLayoutVersion: 1, share: null, ownerMetadata,
            metadata: createMachineContentCodec({ encryptionKey: served, encryptionVariant: 'dataKey' }).encodeStored({ v: 1 }),
            dataEncryptionKey: envelope.toString('base64') }) } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
            mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        throw new Error(`Unexpected Home read ${path}`);
    });
    const client = new ApiMachineClient(boundary.credentials.token, { id: machineId, encryptionMode: 'e2ee',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, encryptionKey: machineKey, encryptionVariant: 'dataKey',
    }, undefined, { readLiveSessionRpcEncryption: async () => scenario.local === 'not_local' ? 'not_local' : scenario.local === 'unavailable' ? null
        : { mode: 'e2ee', ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' } } });
    onTestFinished(() => client.shutdown());
    const manager = Reflect.get(client, 'rpcHandlerManager') as RpcHandlerManager;
    const input = { authorization: { sessionId, authentication: {} }, signal: new AbortController().signal };
    const decision = await Reflect.get(manager, 'resolveSessionDecisionContext')(input);
    const browser = await Reflect.get(manager, 'resolveSessionBrowserContent')(input);
    if (scenario.answers !== 'session') {
        const refusal = scenario.answers && { errorCode: scenario.answers };
        expect([decision, browser]).toEqual([refusal, refusal]);
        return;
    }
    const sent = createMachineContentCodec({ encryptionKey: sessionKey, encryptionVariant: 'dataKey' }).encodeRpc({ decision: 'approve' });
    expect(await decision.content.cipher.decryptRaw(sent)).toEqual({ decision: 'approve' });
    expect(browser.decodeRpc(sent)).toEqual({ decision: 'approve' });
});

const fixtureSource = new URL('../../../../packages/tests/src/testkit/actionExecutorBoundary.ts', import.meta.url).href;
const { createActionExecutorBoundaryFixture }: {
    createActionExecutorBoundaryFixture(overrides: Partial<ActionExecutorDeps>): ActionExecutorDeps;
} = await import(fixtureSource);

it.each([
    { accountMode: 'e2ee', sessionMode: 'plain' },
    { accountMode: 'e2ee', sessionMode: 'e2ee' },
    { accountMode: 'plain', sessionMode: 'plain' },
] as const)('answers the same Ask when allowed for a $sessionMode Session on a $accountMode Account', async ({ accountMode, sessionMode }) => {
    const keys = tweetnacl.sign.keyPair();
    const installationId = '11111111-1111-4111-8111-111111111111';
    boundary.identity = { version: 1, installationId, createdAt: 1, publicKey: Buffer.from(keys.publicKey).toString('base64url'),
        privateKey: Buffer.from(keys.secretKey).toString('base64url') };
    const secret = new Uint8Array(32).fill(8);
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.fixture`;
    boundary.credentials = { token, encryption: accountMode === 'e2ee' ? { type: 'legacy', secret } : null };
    const sessionId = 'c' + '8'.repeat(24), machineId = 'machine', artifactId = 'requester-ask';
    const encryption = sessionMode === 'e2ee' ? { mode: 'e2ee' as const, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } }
        : { mode: 'plain' as const };
    const codec = createMachineContentCodec(encryption.mode === 'plain' ? { encryptionMode: 'plain' } : encryption.ctx);
    const needsRunner = accountMode === 'e2ee' && sessionMode === 'plain';
    let local = false;
    let active = needsRunner; // Active on another computer at first for the old plain Session.
    let reportedMachineId = needsRunner ? 'other-machine' : machineId;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
            id: sessionId, active, encryptionMode: sessionMode, metadata: codec.encodeStored({ machineId: reportedMachineId, path: '/repo' }),
            dataEncryptionKey: null,
        }) } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
            mode: accountMode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        throw new Error(`Unexpected Home read ${path}`);
    });
    const client = new ApiMachineClient(token, { id: machineId,
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        ...(accountMode === 'e2ee'
            ? { encryptionMode: accountMode, encryptionKey: secret, encryptionVariant: 'legacy' as const }
            : { encryptionMode: accountMode }),
    }, undefined, { readLiveSessionRpcEncryption: async () => local ? { mode: 'plain' } : 'not_local' });
    onTestFinished(() => client.shutdown());
    const manager = Reflect.get(client, 'rpcHandlerManager') as RpcHandlerManager;
    const actionId = 'session.message.send', requestId = 'ask-original', serverId = configuration.activeServerId, serverIdentityId = 'srv_browser_home';
    const actionArgs = { sessionId, message: 'Ask preview' };
    const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const target = { kind: 'session' as const, sessionId };
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const };
    const actionRequestAttributionV1 = { requestRef: 'requester-ref', requester: { serverId, accountId: 'asker' },
        persona: { serverId, sessionId }, origin: null };
    const context: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation', runtimeAccountId: 'custodian', defaultSessionId: sessionId,
        serverId, serverIdentityId, actionRequestId: requestId, actionCaller: caller, callerPermissionMode: 'default',
        causalPermissionAuthority, externalActionTarget: target, actionRequestAttributionV1,
        sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn', via: 'action' },
        externalActionExecutionAuthorization: { v: 1, token: 'ask-origin', binding: {
            serverIdentityId, accountId: 'custodian', custodianAccountId: 'custodian', machineId, installationId, actionId, requestId, target,
            authentication: { kind: 'account', tokenEpoch: 1 },
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: actionArgs }),
            sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: 'default', causalPermissionAuthority, requestId, actionRequestAttributionV1 },
            sessionActionSource: { machineId, installationId },
        } },
        signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ ...args,
            authorizationToken: args.authorization.token, privateKey: keys.secretKey }),
    };
    const requesterConfirmation = buildApprovalRequesterConfirmationV1({ context, actionId, input: actionArgs });
    if (!requesterConfirmation) throw new Error('Expected requester confirmation');
    const executionOriginV1 = buildApprovalExecutionOriginV1({ context, actionId, input: actionArgs, targetSessionId: sessionId, requesterConfirmation });
    if (!executionOriginV1) throw new Error('Expected signed Ask origin');
    let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId, actionArgs, summary: 'Ask preview',
        requesterConfirmation, executionOriginV1 });
    registerApprovalRpcHandlers({ rpcHandlerManager: manager, actionExecutor: createActionExecutor(createActionExecutorBoundaryFixture({
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
        isApprovalExecutionOriginCurrent: async () => true,
    })) });

    const decide = async (callId: string) => {
        const method = `${sessionId}:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`;
        const content = resolveSessionRpcContent(encryption);
        const params = await socketRpcCodec.encodeParams(content, { artifactId, decision: 'reject', sessionId }, { method, callId });
        const response = await manager.handleRequest({ method, params, callerAuthority: 'present_user',
            authorization: { kind: 'session.permission.respond', sessionId, authentication: { tokenEpoch: 1 },
                actor: { kind: 'accountUser', accountId: 'asker', relationship: 'sharedApprover' } },
        }, undefined, 'authenticated_home_socket');
        return await socketRpcCodec.decodeResult(content, projectSocketRpcTargetAcknowledgementV1(response), callId);
    };
    if (needsRunner) {
        expect(await decide('73'.repeat(16))).toMatchObject({ ok: false, errorCode: 'session_not_running', effectAttempted: false });
        expect(stored.status).toBe('open');
        active = false;
        reportedMachineId = machineId;
        expect(await decide('74'.repeat(16))).toMatchObject({ ok: false, errorCode: 'session_not_running', effectAttempted: false });
        expect(stored.status).toBe('open');
        expect(stored.decision).toBeUndefined();
        local = active = true;
    }
    expect(await decide('75'.repeat(16))).toMatchObject({ ok: true, status: 'rejected' });
    expect(stored).toMatchObject({ status: 'rejected', decision: { kind: 'reject', decidingAccountId: 'asker' } });
});
