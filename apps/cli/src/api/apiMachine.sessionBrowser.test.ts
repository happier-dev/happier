import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionSignedAuthenticationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createDaemonApprovalExecutionAuthorizationPreparer } from '@/daemon/externalActions/approvalExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createInstalledAccountActionCustody, projectInstalledAccountEncryption } from '@/daemon/externalActions/installedAccountEncryption';
import { createSessionMembershipReadFixture } from '../../../../packages/protocol/src/sessions/read/sessionReadBatchV1.testkit';
import { resolveApprovalExecutionOriginV1 } from "../../../../packages/protocol/src/actions/executor/approvalOrigins";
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
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { APPROVAL_RESULT_LOCAL_ID_PREFIX, ApprovalRequestV2Schema, buildApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { projectApprovalRequestForPublicRead } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { registerApprovalRpcHandlers } from '@/rpc/handlers/approvals';
import { resolveSessionRpcContent } from '@/session/transport/rpc/sessionRpc';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { deriveBoxPublicKeyFromSeed, sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { configuration } from '@/configuration';
import { encodeStoredCredentials, type StoredCredentials } from '@/persistence';
import { createMachineContentCodec } from './machine/machineStoredContent';
import { encodeBase64, getRandomBytes } from './encryption';
import { resolveServerHttpBaseUrl } from './client/serverHttpBaseUrl';
import { ApiMachineClient } from './apiMachine';
import type { RpcHandlerManager } from './rpc/RpcHandlerManager';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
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
    const pair = installationKeyPairFixture();
    boundary.identity = { version: 1, installationId: '11111111-1111-4111-8111-111111111111', createdAt: 1,
        publicKey: Buffer.from(pair.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(pair.secretKey).toString('base64url') };
    const token = (sub: string) => `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.fixture`;
    boundary.credentials = { token: token('custodian'), encryption: null };
    const seed = new Uint8Array(32).fill(3), sessionKey = new Uint8Array(32).fill(9);
    const publicKey = deriveBoxPublicKeyFromSeed(seed);
    const guest: StoredCredentials = { token: token('guest'), encryption: mode === 'plain' ? null
        : { type: 'dataKey', machineKey: seed, publicKey } };
    const sealedKey = sealBoxBundle({ plaintext: sessionKey, recipientPublicKey: publicKey, randomBytes: getRandomBytes });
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
    const pair = installationKeyPairFixture();
    boundary.identity = { version: 1, installationId: '11111111-1111-4111-8111-111111111111', createdAt: 1,
        publicKey: Buffer.from(pair.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(pair.secretKey).toString('base64url') };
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
    const publicKey = deriveBoxPublicKeyFromSeed(machineKey);
    const pair = installationKeyPairFixture();
    boundary.identity = { version: 1, installationId: '11111111-1111-4111-8111-111111111111', createdAt: 1,
        publicKey: Buffer.from(pair.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(pair.secretKey).toString('base64url') };
    boundary.credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.fixture`,
        encryption: { type: 'dataKey', machineKey, publicKey } };
    const sessionId = 'c' + '6'.repeat(24), machineId = 'machine';
    const served = scenario.sealed === 'session' ? sessionKey : otherKey;
    const envelope = Buffer.concat([Buffer.alloc(1), sealBoxBundle({ plaintext: served, recipientPublicKey: publicKey, randomBytes: getRandomBytes })]);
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
    const keys = installationKeyPairFixture();
    const installationId = '11111111-1111-4111-8111-111111111111';
    boundary.identity = { version: 1, installationId, createdAt: 1, publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'),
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

type SessionAskCase = Readonly<{
    title: string;
    proposal: boolean;
    accountMode: 'plain' | 'e2ee';
    running: boolean;
    evidence: 'matching' | 'missing' | 'otherAsk';
    input?: 'title' | 'defaults' | 'self' | 'altered';
    unadmitted?: true;
    readUnavailable?: true;
    authenticationKind?: 'terminal';
}>;

it.each<SessionAskCase>([
    { title: 'executes a direct encrypted Session Ask once', proposal: false, accountMode: 'e2ee', running: false, evidence: 'matching' },
    { title: 'executes an encrypted Session proposal once while stopped', proposal: true, accountMode: 'e2ee', running: false, evidence: 'matching' },
    { title: 'executes an encrypted Session proposal once while running', proposal: true, accountMode: 'e2ee', running: true, evidence: 'matching' },
    { title: 'changes the title of a running encrypted Session once', proposal: true, accountMode: 'e2ee', running: true, evidence: 'matching', input: 'title' },
    { title: 'keeps a running encrypted Session title Ask open after an artifact read failure', proposal: true, accountMode: 'e2ee', running: true, evidence: 'matching', input: 'title', readUnavailable: true },
    { title: 'changes the title of a stopped encrypted Session once', proposal: true, accountMode: 'e2ee', running: false, evidence: 'matching', input: 'title' },
    { title: 'refuses a title proposal without Home approval admission', proposal: true, accountMode: 'e2ee', running: false, evidence: 'matching', input: 'title', unadmitted: true },
    { title: 'refuses a stopped encrypted Session proposal without key evidence', proposal: true, accountMode: 'e2ee', running: false, evidence: 'missing' },
    { title: 'refuses a running encrypted Session proposal without key evidence and permits Reject', proposal: true, accountMode: 'e2ee', running: true, evidence: 'missing' },
    { title: 'executes a proposal with schema defaults once', proposal: true, accountMode: 'e2ee', running: false, evidence: 'matching', input: 'defaults' },
    { title: 'executes a proposal with a self Session selector once', proposal: true, accountMode: 'e2ee', running: false, evidence: 'matching', input: 'self' },
    { title: 'refuses an encrypted Session proposal with altered reviewed input', proposal: true, accountMode: 'e2ee', running: false, evidence: 'matching', input: 'altered' },
    { title: 'executes a stopped encrypted Session proposal with terminal sign-in', proposal: true, accountMode: 'e2ee', running: false, evidence: 'matching', authenticationKind: 'terminal' },
    { title: 'executes a running encrypted Session proposal with terminal sign-in', proposal: true, accountMode: 'e2ee', running: true, evidence: 'matching', authenticationKind: 'terminal' },
    { title: 'refuses an encrypted Session proposal carrying key evidence from another Ask', proposal: true, accountMode: 'e2ee', running: false, evidence: 'otherAsk' },
    { title: 'executes an encrypted Session proposal on a now-plain Account', proposal: true, accountMode: 'plain', running: false, evidence: 'missing' },
])('$title when a colleague answers', async row => {
    const { proposal, accountMode, running, evidence, input: inputCase } = row;
    const authenticationKind = row.authenticationKind ?? 'account';
    const keys = installationKeyPairFixture();
    const installationId = '11111111-1111-4111-8111-111111111111';
    boundary.identity = { version: 1, installationId, createdAt: 1, publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'),
        privateKey: Buffer.from(keys.secretKey).toString('base64url') };
    const secret = new Uint8Array(32).fill(8);
    const credentials: StoredCredentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.fixture`,
        encryption: { type: 'legacy', secret }, ...(accountMode === 'plain' ? { accountE2eeCustody: 'historical' } : {}) };
    boundary.credentials = credentials;
    const sessionId = 'c' + '8'.repeat(24), machineId = 'machine', artifactId = 'requester-ask';
    const encryption = { mode: 'e2ee' as const, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } };
    const codec = createMachineContentCodec(encryption.ctx);
    const title = 'Reviewed title';
    let titleSession = inputCase === 'title' ? createSessionRecordFixture({
        id: sessionId, active: running, encryptionMode: 'e2ee', dataEncryptionKey: null, metadataLayoutVersion: 1, share: null,
        metadata: codec.encodeStored({ v: 1, summary: { text: 'Original title', updatedAt: 1 } }),
        agentState: codec.encodeStored({}), agentStateVersion: 1,
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            material: { type: 'legacy', secret }, ownerMetadata: { v: 1 },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            randomBytes: tweetnacl.randomBytes,
        }),
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    }) : undefined;
    const readTitleOwnerCurrentness = titleSession ? createAccountEncryptionCurrentnessRequestFixture(credentials) : undefined;
    const titleWriteTokens: unknown[] = [];
    vi.spyOn(axios, 'patch').mockImplementation(async (url, body, config) => {
        if (!titleSession || new URL(String(url)).pathname !== `/v2/sessions/${sessionId}`) {
            throw new Error(`Unexpected Home patch ${url}`);
        }
        const patch = SessionMetadataOwnerPatchV1Schema.parse(body);
        expect(config?.headers?.[AUTHORITY_CEILING_HEADER_V1]).toBe('account_automation');
        expect(patch.sharedMetadata.expectedVersion).toBe(titleSession.metadataVersion);
        expect(patch.expectedOwnerMetadata).toEqual(titleSession.ownerMetadata);
        titleWriteTokens.push(config?.headers?.Authorization);
        titleSession = { ...titleSession, metadata: patch.sharedMetadata.ciphertext,
            metadataVersion: titleSession.metadataVersion + 1, ownerMetadata: patch.ownerMetadata };
        return { status: 200, data: { success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: titleSession.metadataVersion }, agentState: { version: 2 } } };
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: titleSession ?? createSessionRecordFixture({
            id: sessionId, active: running, encryptionMode: 'e2ee', metadata: codec.encodeStored({ machineId, path: '/repo' }),
            dataEncryptionKey: null,
        }) } };
        if (path === '/v1/account/encryption/currentness') return readTitleOwnerCurrentness?.() ?? { status: 200, data: {
            mode: accountMode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: accountMode, updatedAt: 1 } };
        if (path === '/v2/account/settings') return { status: 200, data: {
            version: 1, content: prepareAccountSettingsV2Content({
                writePolicy: admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: null }),
                credentials, raw: {}, envelopeKind: accountMode === 'e2ee' ? 'encrypted' : 'plain',
            }),
        } };
        throw new Error(`Unexpected Home read ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
        throw new Error(`Unexpected Home write ${path}`);
    });
    const client = new ApiMachineClient(credentials.token, { id: machineId, encryptionMode: 'e2ee',
        encryptionKey: secret, encryptionVariant: 'legacy', metadata: null, metadataVersion: 0,
        daemonState: null, daemonStateVersion: 0,
    }, undefined, { readLiveSessionRpcEncryption: async ({ sessionId: id }) => running && id === sessionId ? encryption : 'not_local' });
    onTestFinished(() => client.shutdown());
    const manager = Reflect.get(client, 'rpcHandlerManager') as RpcHandlerManager;
    const actionId = inputCase === 'title' ? 'session.title.set'
        : inputCase === 'defaults' ? 'subagents.plan.start' : inputCase === 'self' ? 'session.message.reply' : 'session.message.send';
    const requestId = 'ask-original', serverId = configuration.activeServerId, serverIdentityId = 'srv_browser_home';
    const message = 'Ask preview';
    const reply = { requestLocalId: 'original-question', reply: { kind: 'answer', message } };
    const actionArgs = inputCase === 'defaults' ? { sessionId, instructions: 'Draft a plan', backendTargetKeys: ['agent:codex'] }
        : inputCase === 'self' ? { sessionId: 'self', ...reply } : inputCase === 'title' ? { sessionId, title } : { sessionId, message };
    const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
    const target = { kind: 'session' as const, sessionId };
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const };
    const actionRequestAttributionV1 = { requestRef: 'requester-ref', requester: { serverId, accountId: 'asker' },
        persona: { serverId, sessionId }, origin: null };
    const installedEncryption = projectInstalledAccountEncryption(credentials);
    if (!installedEncryption) throw new Error('Expected installed Account encryption material');
    const authentication: ExternalActionSignedAuthenticationV1 = authenticationKind === 'terminal'
        ? { kind: 'terminal', tokenEpoch: 1 }
        : { kind: 'account', tokenEpoch: 1 };
    const rootActionId = proposal ? 'approval.request.create' : actionId;
    const rootInput = proposal ? { actionId, actionArgs,
        summary: 'Ask preview', createdBy: { surface: 'agent' } } : actionArgs;
    const originalActionEnvelope = accountMode === 'plain'
        ? { v: 1 as const, requestId, target, input: StrictJsonValueSchema.parse(rootInput) } : sealExternalActionRequestV2({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: { accountId: 'custodian', serverIdentityId, actionId: rootActionId, requestId, target, authentication },
        material: installedEncryption.material, input: rootInput, randomBytes: tweetnacl.randomBytes,
    });
    const context: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation', runtimeAccountId: 'custodian', defaultSessionId: sessionId,
        serverId, serverIdentityId, actionRequestId: requestId, actionCaller: caller, callerPermissionMode: 'default',
        causalPermissionAuthority, externalActionTarget: target, actionRequestAttributionV1,
        sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn', via: 'action' },
        originalActionEnvelope,
        externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'ask-origin', binding: {
            serverIdentityId, accountId: 'custodian', custodianAccountId: 'custodian', machineId, installationId, actionId: rootActionId, requestId, target,
            authentication, accountEncryptionMode: accountMode,
            ...(originalActionEnvelope.v === 2 && originalActionEnvelope.machineRuntimeDemand
                ? { machineRuntimeDemand: originalActionEnvelope.machineRuntimeDemand } : {}),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
            sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: 'default', causalPermissionAuthority, requestId, actionRequestAttributionV1 },
            sessionActionSource: { machineId, installationId },
        } }),
        signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ ...args,
            authorizationToken: args.authorization.token, privateKey: keys.secretKey }),
    };
    let stored: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
    const readStored = () => {
        if (!stored) throw new Error('Expected a stored Ask');
        return stored;
    };
    const messages: string[] = [];
    const plans: unknown[] = [];
    const replies: unknown[] = [];
    const receipts: string[] = [];
    const writes: string[] = [];
    let failArtifactRead = 'readUnavailable' in row && row.readUnavailable === true;
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const resolveCurrentMachineExecutionOriginContext = async () => ({ machineId, serverIdentityId });
    const titleDeps = titleSession ? createCliActionDeps({
        token: credentials.token, credentials, sessionId, ...encryption, serverId, serverIdentityId, serverHttpBaseUrl,
        actionsSettingsProvider: createActionSettingsProvider({
            accountSettings: accountSettingsParse({ codingPromptBehaviorV1: { sessionTitleUpdates: 'ongoing' } }),
        }),
    }) : undefined;
    const prepareApprovalExecutionAuthorization = createDaemonApprovalExecutionAuthorizationPreparer({
        machineId, serverId, serverBaseUrl: resolveServerHttpBaseUrl(), installedAccountId: 'custodian',
        receivingCustody: createInstalledAccountActionCustody(credentials, 'custodian'),
        resolveCurrentMachineExecutionOriginContext,
        prepareRequesterAccountContext: ({ authorization, signal, approvedAskReplay }) => prepareInstalledRequesterAccountActionContext({
            authorization, signal, approvedAskReplay, purpose: { kind: 'external_action' },
            machineId, serverId, serverHttpBaseUrl, ownCredentials: credentials,
            resolveCurrentMachineExecutionOriginContext, resolveAuthenticatedOwnAccountId: async () => 'custodian',
            // The persisted host supplies the exact stopped Session's retained owner credentials.
            resolveRequesterSessionBootstrap: async (id, attribution) =>
                id === sessionId && attribution.accountId === 'custodian' ? {
                    credentials, attribution, serverHttpBaseUrl, getBoundSessionId: () => sessionId,
                    isCurrent: async () => true, release: async () => {},
                } : null,
            createExecutor: () => executor,
        }),
        resolveEncryption: async () => ({ ...installedEncryption, serverIdentityId }),
        daemonWorkSignal: new AbortController().signal,
    });
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        ...(titleDeps ? {
            sessionStateFieldSet: titleDeps.sessionStateFieldSet,
            targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
                credentials,
                targetActionApprovals: {
                    targetActionApprovalsGet: async () => {
                        if (failArtifactRead) throw Object.assign(new Error('Artifact connection closed'), { code: 'ECONNRESET' });
                        return null; // This fixture contains a built-in Ask, so the target-Action probe leaves it to that owner.
                    },
                    targetActionApprovalsUpdate: async () => { throw new Error('Unexpected target-Action write'); },
                },
            }),
        } : {}),
        prepareApprovalExecutionAuthorization,
        actionAutomations: createActionAutomationPortV1({ accountId: 'custodian', seed: async () => ({ v: 1, rows: [] }),
            settle: async () => undefined }),
        sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, [sessionId]),
        sessionStatusGet: async () => ({ ok: true, session: { id: sessionId, machineId } }),
        resolveAgentStartContext: async () => ({ caller, initiator: 'user',
            baseline: { machineId, directory: '/repo' }, roles: {}, ledSubtreeSessionIds: [sessionId], workDepthLimit: 4,
            callerPermissionCeiling: 'default' }),
        sessionSendMessage: async ({ message, localId }) => {
            if (localId?.startsWith(APPROVAL_RESULT_LOCAL_ID_PREFIX)) {
                receipts.push(localId);
                return { status: 'accepted', localId };
            }
            messages.push(message);
            return { status: 'accepted', localId: 'approved-effect' };
        },
        executionRunStart: async (request) => {
            plans.push(request);
            return { ok: true, runId: 'approved-plan' };
        },
        sessionMessageReply: async ({ sessionId, requestLocalId, reply }) => {
            replies.push({ sessionId, requestLocalId, reply });
            return { v: 1, ok: true, progress: { v: 1, mode: 'wait', disposition: 'inline' } };
        },
        approvalsCreate: async ({ request }) => {
            stored = ApprovalRequestV2Schema.parse(request);
            return { artifactId };
        },
        approvalsGet: async () => stored ?? null,
        approvalsUpdate: async ({ request, expectedStatus }) => {
            const next = ApprovalRequestV2Schema.parse(request);
            const transition = decideApprovalRequestTransition(readStored(), next, { expectedStatus });
            if (!transition.ok) return { ...transition, writeCommitted: false };
            stored = next;
            writes.push(stored.status);
            return { ok: true };
        },
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
            accountId: 'custodian', machineId, serverId, resolveCurrentMachineExecutionOriginContext,
            externalActionMachinePublicKey: keys.publicKey,
            verifyExternalExecutionAuthorization: async () => true, // Home network boundary
            resolveTarget: async ({ target }) => target?.kind === 'session' && target.sessionId === sessionId ? target : null,
            resolveCurrentPermissionMode: async () => 'default',
            isAccountCurrent: async () => true,
            listAccountApiTokens: async () => ({ tokens: [] }),
        }),
    }));
    if (proposal) {
        const proposed = await executor.execute('approval.request.create',
            { actionId, actionArgs, summary: 'Ask preview', createdBy: { surface: 'agent' } }, context);
        expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { artifactId } });
    } else {
        const requesterConfirmation = buildApprovalRequesterConfirmationV1({ context, actionId, input: actionArgs });
        if (!requesterConfirmation) throw new Error('Expected requester confirmation');
        const origin = resolveApprovalExecutionOriginV1({ context, actionId, input: actionArgs, targetSessionId: sessionId, requesterConfirmation });
        if (!origin.ok) throw new Error(JSON.stringify(origin.failureCause));
        stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId, actionArgs, summary: 'Ask preview',
            requesterConfirmation, executionOriginV1: origin.origin });
    }
    const open = readStored();
    const { proposalKeyEvidence, ...originWithoutEvidence } = open.executionOriginV1;
    expect(open.executionOriginV1.originalActionEnvelope).toEqual(proposal ? undefined : originalActionEnvelope);
    expect(projectApprovalRequestForPublicRead(open)).not.toHaveProperty('executionOriginV1.proposalKeyEvidence');
    if (inputCase === 'defaults') expect(open.actionArgs).toMatchObject({ retentionPolicy: 'ephemeral' });
    if (inputCase === 'self') expect(open.actionArgs).toEqual({ sessionId, ...reply });
    if (inputCase === 'altered') {
        const actionArgs = { sessionId, message: 'Altered after review' };
        // Change the editable confirmation too, leaving the installation signature as issued.
        const requesterConfirmation = buildApprovalRequesterConfirmationV1({ context, actionId, input: actionArgs });
        stored = ApprovalRequestV2Schema.parse({ ...open, actionArgs, requesterConfirmation });
    }
    if (evidence === 'missing') stored = { ...open, executionOriginV1: originWithoutEvidence };
    if (evidence === 'otherAsk') {
        const otherEvidence = sealExternalActionRequestV2({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: { accountId: 'custodian', serverIdentityId, actionId: rootActionId, requestId: 'another-ask', target, authentication },
            material: installedEncryption.material, input: rootInput, randomBytes: tweetnacl.randomBytes,
        });
        stored = { ...open, executionOriginV1: { ...open.executionOriginV1, proposalKeyEvidence: otherEvidence } };
    }
    // The daemon executor harness supplies its authenticated Account and Home to Session decisions.
    registerApprovalRpcHandlers({ rpcHandlerManager: manager, actionExecutor: {
        execute: (id, input, decisionContext) => executor.execute(id, input, {
            ...decisionContext, runtimeAccountId: 'custodian', serverId, serverIdentityId,
        }),
    } });

    const decide = async (callId: string, decision: 'approve' | 'reject' = 'approve') => {
        const method = `${sessionId}:${RPC_METHODS.APPROVAL_REQUEST_DECIDE}`;
        const content = resolveSessionRpcContent(encryption);
        const params = await socketRpcCodec.encodeParams(content, { artifactId, decision, sessionId }, { method, callId });
        const response = await manager.handleRequest({ method, params, callerAuthority: 'present_user',
            ...('unadmitted' in row ? {} : { authorization: {
                kind: 'session.permission.respond', sessionId, authentication: { tokenEpoch: 1 },
                actor: { kind: 'accountUser', accountId: 'asker', relationship: 'sharedApprover' },
            } }),
        }, undefined, 'authenticated_home_socket');
        if ('unadmitted' in row) return response;
        return await socketRpcCodec.decodeResult(content, projectSocketRpcTargetAcknowledgementV1(response), callId);
    };
    if (failArtifactRead) {
        expect(await decide('74'.repeat(16))).toMatchObject({
            ok: false, errorCode: 'approval_context_unavailable', effectAttempted: false,
        });
        expect(readStored()).toEqual(open);
        expect(writes).toEqual([]);
        expect(titleWriteTokens).toEqual([]);
        expect(receipts).toEqual([]);
        failArtifactRead = false;
    }
    const result = await decide('75'.repeat(16));
    if ('unadmitted' in row) {
        expect(result).toMatchObject({ errorCode: 'RPC_FORBIDDEN', effectAttempted: false });
        expect(readStored().status).toBe('open');
        expect(writes).toEqual([]);
        expect(titleWriteTokens).toEqual([]);
        expect(receipts).toEqual([]);
        return;
    }
    if (proposal && accountMode === 'e2ee' && (evidence !== 'matching' || inputCase === 'altered')) {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_stale', effectAttempted: false,
            details: { reason: inputCase === 'altered' ? 'credential_changed' : 'proposal_key_evidence_unavailable' } });
        expect(readStored().status).toBe('open');
        expect(readStored().decision).toBeUndefined();
        expect(writes).toEqual([]);
        expect(messages).toEqual([]);
        expect(receipts).toEqual([]);
        const rejected = await decide('76'.repeat(16), 'reject');
        expect(rejected, JSON.stringify(rejected)).toMatchObject({ ok: true, status: 'rejected' });
        expect(readStored().executionOriginV1.proposalKeyEvidence).toBeUndefined();
        return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, status: 'executed' });
    expect(proposalKeyEvidence).toEqual(proposal && accountMode === 'e2ee' ? originalActionEnvelope : undefined);
    expect(readStored()).toMatchObject({ status: 'executed', decision: { kind: 'approve', decidingAccountId: 'asker' } });
    expect(readStored().executionOriginV1.proposalKeyEvidence).toBeUndefined();
    await decide('76'.repeat(16));
    if (titleSession) {
        expect(titleWriteTokens).toEqual([`Bearer ${credentials.token}`]);
        expect(codec.decodeStored(titleSession.metadata)).toMatchObject({ summary: { text: title } });
    }
    expect(messages).toEqual(inputCase === undefined ? [message] : []);
    expect(plans).toHaveLength(inputCase === 'defaults' ? 1 : 0);
    expect(replies).toEqual(inputCase === 'self' ? [{ sessionId, ...reply }] : []);
    expect(receipts).toEqual(proposal ? [`${APPROVAL_RESULT_LOCAL_ID_PREFIX}${artifactId}`] : []);
});
