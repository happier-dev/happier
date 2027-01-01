import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { prepareRecipientSealedExternalActionTransportV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import {
    readRequesterAccountContextTargetOwnerAccountIdV1, sealExternalActionRequesterAccountContextV1,
} from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { resolveExternalActionRootInvocationAuthority } from '@/api/externalActionExecutionAuthorization';
import * as installationStore from '@/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { createLeftBehindPass } from '@/daemon/processes/leftBehind/leftBehindPass';
import { createMachineProcessesView } from '@/daemon/processes/view/createMachineProcessesView';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { emptyVitalsHistoryStore as historyStore } from '@/daemon/vitals/history/emptyVitalsHistoryStore.testkit';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import type { ProcessCensusInput, ProcessCensusSnapshot } from '@/processes/census/processCensus';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { registerDaemonProcessesRpcHandlers } from './daemonProcesses';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Native census I/O is the system boundary; ownership, view, admission and custody owners are real.
const census = vi.hoisted(() => ({ read: vi.fn<(input: ProcessCensusInput) => Promise<ProcessCensusSnapshot>>() }));
vi.mock('@/processes/census/processCensus', async importOriginal => ({
    ...await importOriginal<typeof import('@/processes/census/processCensus')>(), readProcessCensus: census.read,
}));
afterEach(() => { vi.restoreAllMocks(); census.read.mockReset(); });

const homeIdentityId = 'srv_shared_machine_home';
const serverHttpBaseUrl = 'https://shared-machine-home.test';
const machineId = 'alice-machine';
const installationId = 'alice-installation';
const tokenFor = (accountId: string) => `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;

it('serves a switched member’s Agent Session on the owner’s shared Machine without opening the member’s Settings', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const receiver = installationKeyPairFixture(new Uint8Array(32).fill(81));
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, installationId, createdAt: 1,
        publicKey: Buffer.from(receiver.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(receiver.secretKey).toString('base64url') });
    // Bob has switched to account-scoped writes. His content root never leaves his own Machines,
    // so Alice's Machine receives only his predecessor pair and cannot open his Settings.
    const bobSecret = new Uint8Array(32).fill(82);
    const bob: StoredCredentials = { token: tokenFor('bob'), credentialProvenance: 'stored_session', encryption: { type: 'legacy', secret: bobSecret } };
    const carol: StoredCredentials = { token: tokenFor('carol'), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(83) } };
    const alice: StoredCredentials = { token: tokenFor('alice'), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(84) } };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 27 });
    const bobCurrentness = { mode: 'e2ee', version: 1, signingKeyFingerprint: 'bob-signing', updatedAt: 1, accountScopedWriteV2At: 27,
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
            nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(bobSecret)).publicKey) };
    const bobSettings = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy, kind: 'account_settings',
        material: { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(85) }, payload: {}, randomBytes: nacl.randomBytes }) };
    const requesterReads: string[] = [];
    // Profile, Settings, currentness and root verification are the Home boundary.
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const path = new URL(String(url)).pathname;
        requesterReads.push(path);
        const bearer = String(config?.headers?.Authorization ?? config?.headers?.authorization ?? '');
        if (path === '/v1/account/profile') return { status: 200, data: { id: bearer.includes(tokenFor('carol')) ? 'carol' : 'bob' } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: bobSettings, version: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: bobCurrentness };
        throw new Error(`Unexpected requester Home read ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async url => {
        if (new URL(String(url)).pathname.startsWith('/v1/actions/')) return { status: 200, data: { ok: true } };
        throw new Error(`Unexpected requester Home write ${String(url)}`);
    });

    // The Agent Session's host minted this root at Home for Alice's Machine and seals the
    // requester box exactly as its Machine RPC sealer does: predecessor pair, no Settings policy.
    const input = { machineId, serverId: homeIdentityId, scope: 'happier' as const, view: 'owners' as const };
    const sessionActionOrigin = { v: 1 as const, caller: { kind: 'session' as const, sessionId: 'bob-agent-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'agent-processes-request' };
    const signed = { serverIdentityId: homeIdentityId, accountId: 'bob', authentication: { kind: 'account' as const, tokenEpoch: 1 },
        actionId: 'machines.processes.list', requestId: 'agent-processes-request', target: { kind: 'machine' as const, machineId } };
    const envelope = sealExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: signed, input, randomBytes: nacl.randomBytes,
        ...prepareRecipientSealedExternalActionTransportV2({ foreignCustodian: true, accountEncryptionMode: 'e2ee' }, nacl.randomBytes)! });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'agent-processes-root', binding: {
        ...signed, custodianAccountId: 'alice', machineId, installationId, accountEncryptionMode: 'e2ee', admittedMachineRole: 'use',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), sessionActionOrigin,
        sessionActionSource: { machineId: 'bob-machine', installationId: 'bob-installation' } } });
    const purpose = { kind: 'machine_rpc' as const, method: RPC_METHODS.MACHINES_PROCESSES_LIST, params: input };
    const sealFor = async (credentials: StoredCredentials) => sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
        credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
        ...installationRecipientFixture(receiver), randomBytes: nacl.randomBytes });

    census.read.mockImplementation(async () => ({ status: 'ok', capturedAtMs: Date.now(), logicalCpus: 2, rows: [{ pid: 100, ppid: 1,
        start: { startTimeMs: 100 }, principal: { kind: 'uid', value: '1000' }, name: 'daemon', memory: { bytes: 20, kind: 'rss' }, cpuTimeUs: null }] }));
    const runtime = createProcessOwnershipRuntime({ selfPid: 100, platform: 'linux', daemonScopeKey: '123456789abc', listRoots: () => [
        { owner: { kind: 'happier' }, pid: 100, start: { startTimeMs: 100 }, ownerCreatedAtMs: 100, live: true },
    ] });
    const pass = createLeftBehindPass({ processOwnershipRuntime: runtime });
    const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'while_viewing' } });
    const sampler = createMachineVitalsSampler({ readPolicy: () => policy, historyStore, monotonicMs: () => Date.now(),
        readers: { read: async () => { throw new Error('No vitals demand'); } } });
    const view = createMachineProcessesView({ processOwnershipRuntime: runtime, leftBehind: pass, machineVitals: sampler,
        platform: 'linux', selfPid: 100, bootTimeMs: 1000, allProcessesVisible: () => false, requesterForOwner: () => ({ accountId: 'alice' }) });
    let requesterSettingsRefusal: unknown;
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
        // Home verified the installed signer and the Machine grant; the receiving custody owners stay real.
        authorizeRequest: async () => ({ ok: true }),
        prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
            purpose: request.purpose ?? { kind: 'external_action' }, machineId, serverId: 'home-profile', serverHttpBaseUrl,
            ownCredentials: alice, resolveAuthenticatedOwnAccountId: async () => 'alice',
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeIdentityId }),
            createExecutor: context => {
                try {
                    context.savedSecretOperationContext.readSnapshot();
                } catch (error) {
                    requesterSettingsRefusal = error;
                }
                return createActionExecutor(createUnavailableActionTransportDeps());
            } }),
    });
    registerDaemonProcessesRpcHandlers(rpc, { view,
        target: () => ({ serverId: homeIdentityId, machineId, installationId, custodianAccountId: 'alice' }) });
    const request = (callerInputAuthorization: Awaited<ReturnType<typeof sealFor>>, actorAccountId = 'bob') => ({
        method: `${machineId}:${RPC_METHODS.MACHINES_PROCESSES_LIST}`, requestId: 'rpc_home_relay_processes', params: input,
        callerInputAuthorization, callerAuthority: resolveExternalActionRootInvocationAuthority(root), sessionActionOrigin,
        machineAdmission: { actorAccountId, custodianAccountId: 'alice', machineId, installationId, role: 'use' as const, encryptionMode: 'e2ee' as const },
    });
    const run = async (value: ReturnType<typeof request>) => {
        const result = await rpc.handleRequest(value, undefined, 'authenticated_home_socket');
        return typeof result === 'string' ? socketRpcCodec.decodeResult({ mode: 'plain' }, { ok: true, result }, '81'.repeat(16)) : result;
    };
    try {
        await sampler.start();
        const answered = await run(request(await sealFor(bob)));
        expect(answered, JSON.stringify(answered)).toMatchObject({ v: 1, machineId, state: 'live' });
        expect(requesterSettingsRefusal).toMatchObject({
            errorCode: 'requester_account_material_unavailable',
            details: { requirement: 'requester_account_settings' },
            effectAttempted: false,
            failureCause: { phase: 'requester.settings', nativeErrorReason: 'requester_settings_withheld' },
        });
        expect(requesterReads).not.toContain('/v2/account/settings');
        // Cross-person refusals: another person's sign-in in Bob's root, and a Home grant for someone else.
        requesterReads.length = 0;
        expect(await run(request(await sealFor(carol)))).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(requesterReads).not.toContain('/v2/account/settings');
        expect(await run(request(await sealFor(bob), 'carol'))).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
    } finally {
        view.dispose(); pass.dispose(); await sampler.stop();
        await channel.close();
    }
});
