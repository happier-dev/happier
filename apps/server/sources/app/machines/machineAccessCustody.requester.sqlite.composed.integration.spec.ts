import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { installationRecipientFixture, installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import * as filesystem from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi, beforeEach } from 'vitest';
import tweetnacl from 'tweetnacl';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, parseAccountStoredContentCompatibilitySocketAuthV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { registerAccountSignInRoutes } from '@/app/api/routes/auth/registerAccountSignInRoutes';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { forwardRpcCall } from '@/app/api/socket/rpc/forwardRpcCall';
import { readMachineRecipientCensusInTx, removeMachineAccessGrantInTx, resolveMachineAdmission } from './machineAccess';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { dispatchMachineAccessLossCustody, recoverMachineAccessLossCustody } from './machineAccessCustody';
import { captureSqliteTransactionModes } from '@/testkit/observeSqliteRequests';
import { MachineAccessLossCustodyRequestV1Schema, MachineAdmissionVerifyResponseV1Schema, SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { RpcHandlerManager } from '../../../../cli/src/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '../../../../cli/src/api/machine/machineRpcAuthorization';
import { readProcessIdentityByPid } from '../../../../cli/src/daemon/processIdentity';
import { mintSessionTrackingKey, type TrackedSessionMap } from '../../../../cli/src/daemon/sessions/sessionTrackingKey';
import { createLiveWorkProducerGroup, createManagedActivityInventory, type LiveWorkProducerV1 } from '../../../../cli/src/daemon/lifecycle/managedActivity';
import { pluginReloadController } from '../../../../cli/src/plugins/runtime/reload/singleton';
import { isOtherComputerSignIn } from '../../../../cli/src/api/accountSignInForOtherComputer';
import { ApiMachineClient } from '../../../../cli/src/api/apiMachine';
import { createWorkspaceSyncTargetContent, openWorkspaceSyncTargetContent } from '../../../../cli/src/api/rpc/workspaceSyncTargetContent';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { WorkspaceSyncCommittedCopyTargetV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncCommittedCopyV1';
import { createRequesterSessionControlRuntimeFixture } from '../../../../cli/src/daemon/testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '../../../../cli/src/daemon/connectedServices/runtimeRegistry/registry';
import { readOrCreateInstallationIdentity } from '../../../../cli/src/daemon/identity/store';
import { writeStoredCredentialsForServerId } from '../../../../cli/src/persistence';
import { createRequesterCurrentnessSocketHarness } from '../../../../cli/src/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '../../../../cli/src/testkit/http/axiosAdapter';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_EFFECT_ACTION_HEADER, ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { logger } from '../../../../cli/src/ui/logger';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerProjectAccountRowRoutes } from '@/app/api/routes/projects/registerProjectAccountRowRoutes';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '@/app/api/socket/externalActionDispatcher';
import { resolveExternalActionExecutionMachineAdmissionInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { auth } from '@/app/auth/auth';
import { createAccountSignInInTx, revokeAccountSignInInTx } from '@/app/auth/accountSignIns';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { registerMachineTerminalRpcHandlers } from '../../../../cli/src/api/machine/rpcHandlers.terminal';
import { createTerminalPtySessionManager } from '../../../../cli/src/terminal/pty/sessions';
import { readDaemonTerminalPtyConfig } from '../../../../cli/src/terminal/pty/config';
import { createAgentIsolationMemberPreparationBoundary, runAgentIsolationMemberReadinessBoundary } from '../../../../cli/src/daemon/agentIsolation/agentIsolationEffects.testkit';
import { buildAgentIsolationProvisioningSteps, deriveAgentIsolationMemberIdentity } from '../../../../cli/src/daemon/agentIsolation/provisioning';
import { writeAgentIsolationMemberBinding } from '../../../../cli/src/daemon/agentIsolation/memberBindings';
import { createRequesterWorkspaceSyncFixture } from '../../../../cli/src/daemon/startup/createRequesterWorkspaceSyncFixture.testkit';
import { workspaceCheckoutNativeBoundary as syncNative } from '../../../../cli/src/workspaces/activation/workspaceCheckoutNative.testkit';
import { resolveAccountProofKeys } from '../../../../cli/src/auth/accountProofKeys';
import { encodeRequesterCredentials } from '../../../../cli/src/persistence';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { readMachineDevcontainerWorkspaceSyncEndpointInTx } from '@/app/machines/managed/managedRows';
import { WorkspaceSyncSourceWriterTargetRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import type { Socket } from 'socket.io';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { ExternalActionMachineRpcExecutionV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createAuthenticatedFakeSocket, triggerSocketHandler } from '@/app/api/testkit/socketHarness';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { registerProjectTrustRoutes } from '@/app/projects/trust/registerProjectTrustRoutes';
import { PROJECT_TRUST_ROUTE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { MachineInstallationProofPayloadV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeWorkspaceSyncPolicyDigest, WorkspaceSyncConflictInspectRpcResultV1Schema, type WorkspaceSyncEntryExpectationV1, WorkspaceSyncRelationshipCreateRpcRequestV1Schema, WorkspaceSyncTargetBootstrapPrepareV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, buildProjectAccountRowPhysicalKeyV1, ProjectAccountRelationshipGraphV1Schema,
    type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { callExactMachineRpc } from '../../../../cli/src/session/transport/rpc/machineRpc';
import { readProjectAccountRows } from '../../../../cli/src/workspaces/projectAccountRows';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createExternalMcpServer } from '../../../../cli/src/mcp/createExternalMcpServer';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { buildActionExecutorContextForRpc } from '../../../../cli/src/rpc/handlers/_actionDispatchAdapter';
import { workspaceSyncMaterializationReceiptPath } from '../../../../cli/src/workspaces/sync/workspaceSyncTargetBootstrap';
import { ProjectWorkerCopyInspectResultV1Schema } from '@happier-dev/protocol/actions/specs/projectWorkers';
import { createCliApprovalsArtifactStore } from '../../../../cli/src/session/actions/approvals/artifactStore';
import { createExternalActionAuthorizedRequestHeaders, dispatchOriginalAccountAction } from '../../../../cli/src/api/externalActionExecutionAuthorization';
import { configuration as cliConfiguration } from '../../../../cli/src/configuration';
import { readStoredCredentialsForServerId, writeCredentialsTokenOnlyForServerId } from '../../../../cli/src/persistence';
import * as installationStore from '../../../../cli/src/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const shellNativeHome = vi.hoisted(() => ({ value: undefined as Readonly<{ path: string; backing: string; uid: number }> | undefined }));
const syncSocketIo = vi.hoisted(() => vi.fn());
const syncNativeActive = vi.hoisted(() => ({ value: false }));
vi.mock('socket.io-client', async original => {
    const actual = await original<typeof import('socket.io-client')>();
    return { ...actual, io: (...args: Parameters<typeof actual.io>) => syncNativeActive.value ? syncSocketIo(...args) : actual.io(...args) };
});
// The server integration runner imports Node ESM namespaces directly. Replace
// only native ownership/path facts, leaving actual filesystem I/O elsewhere.
vi.mock('node:fs/promises', async original => {
    const actual = await original<typeof import('node:fs/promises')>();
    const { workspaceCheckoutFilesystemBoundary } = await import('../../../../cli/src/workspaces/activation/workspaceCheckoutNative.testkit');
    const { readRequesterWorkspaceSyncAccountFile, requesterWorkspaceSyncInstallationPath } = await import('../../../../cli/src/daemon/startup/requesterWorkspaceSyncFilesystem.testkit');
    const boundary = workspaceCheckoutFilesystemBoundary(actual);
    return { ...boundary,
        // Setup reads the local account files before it asks getent.
        readFile: ((path: unknown, ...args: unknown[]) => readRequesterWorkspaceSyncAccountFile(syncNative.accountLookups, path, args[0])
            ?? Reflect.apply(boundary.readFile, boundary, [requesterWorkspaceSyncInstallationPath(path), ...args])) as typeof actual.readFile,
        async lstat(...args: Parameters<typeof actual.lstat>) {
            const home = shellNativeHome.value;
            return home && String(args[0]) === home.path
                ? Object.assign(await actual.lstat(home.backing), { uid: home.uid, gid: home.uid, mode: 0o40700 }) : boundary.lstat(...args);
        },
        async realpath(...args: Parameters<typeof actual.realpath>) {
            const home = shellNativeHome.value;
            return home && String(args[0]) === home.path ? home.path : boundary.realpath(...args);
        },
    };
});
vi.mock('node:fs', async original => {
    const actual = await original<typeof import('node:fs')>();
    const { requesterWorkspaceSyncInstallationFilesystemBoundary } = await import('../../../../cli/src/daemon/startup/requesterWorkspaceSyncFilesystem.testkit');
    return requesterWorkspaceSyncInstallationFilesystemBoundary(actual);
});
vi.mock('../../../../../packages/cli-common/src/process/execFileWithDeadline', async original => {
    const actual = await original<typeof import('../../../../../packages/cli-common/src/process/execFileWithDeadline')>();
    const { workspaceCheckoutNativeBoundary: native } = await import('../../../../cli/src/workspaces/activation/workspaceCheckoutNative.testkit');
    return { ...actual, execFileWithDeadline: async (...args: Parameters<typeof actual.execFileWithDeadline>) => {
        if (!syncNativeActive.value) return actual.execFileWithDeadline(...args);
        if (args[0] === 'getent') {
            const observed = native.accountLookups.get(JSON.stringify(args[1]));
            if (observed !== undefined) return { stdout: observed, stderr: '' };
        }
        const home = native.mounts[0];
        const readiness = await runAgentIsolationMemberReadinessBoundary({ request: args,
            ...(home ? { nativeHome: { path: home.path, uid: home.uid } } : {}) });
        return readiness ?? actual.execFileWithDeadline(...args);
    } };
});
vi.mock('node:child_process', async original => {
    const actual = await original<typeof import('node:child_process')>();
    const { spawnWorkspaceCheckoutNativeBoundary } = await import('../../../../cli/src/workspaces/activation/workspaceCheckoutNative.testkit');
    return { ...actual, spawn: (command: string, args: readonly string[], options: import('node:child_process').SpawnOptions) => {
        if (syncNativeActive.value && command === 'sudo' && args.at(-1) === 'agent-launch') return spawnWorkspaceCheckoutNativeBoundary(actual.spawn, options);
        if (syncNativeActive.value && args.includes('synchronizer')) return actual.spawn('/bin/cat', [], options);
        return actual.spawn(command, args, options);
    } };
});

describe('Machine grant withdrawal through requester runtime custody', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-requester-custody-', initAuth: true, initEncrypt: false, initFiles: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_filesystem_held_owner', AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it.skipIf(process.platform !== 'linux')('offers a Manage grantee a Shell only in its requester root and refuses foreign terminals', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const installation = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: installation.publicKey, active: true,
            metadata: encodePlainMachineStoredContent({ host: 'shared-shell', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/custodian', happyHomeDir: '/home/custodian/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1,
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: machine.id,
            principal: { kind: 'account', accountId: member.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        const home = await getOrCreateServerIdentityId();
        const requesterIdentity = { kind: 'isolated' as const, separationRequired: true, homeServerIdentityId: home, requester: { serverId: home,
            accountId: member.id, machineId: machine.id, installationId: machine.installationId! } };
        const identity = deriveAgentIsolationMemberIdentity(requesterIdentity);
        const activeServerDir = join(harness.baseDir, `shell-${machine.id}`);
        await filesystem.mkdir(activeServerDir);
        const preparation = createAgentIsolationMemberPreparationBoundary({ activeServerDir, requesterIdentity,
            custodianAccountId: custodian.id, encryptionMode: 'plain', uid: 2401 });
        for (const step of buildAgentIsolationProvisioningSteps({ requesterIdentity, daemonUsername: 'happier',
            daemonPrimaryGroup: 'happier', binaryPath: '/opt/happier/cli/current/happier' })) preparation.installed.add(step.id);
        await writeAgentIsolationMemberBinding(activeServerDir, { ...identity, agentUid: 2401, agentGid: 2401 });
        // Substitute only native uid/home filesystem facts. The actual member
        // operations read and qualify the persisted requester binding.
        shellNativeHome.value = { path: identity.home, backing: activeServerDir, uid: 2401 };
        onTestFinished(() => { shellNativeHome.value = undefined; vi.restoreAllMocks(); });
        const app = createAuthenticatedTestApp();
        machinesRoutes(app);
        const events = new EventEmitter();
        const writes: string[] = [];
        const sessions = createTerminalPtySessionManager({ config: readDaemonTerminalPtyConfig({}).sessionManager,
            env: {}, platform: 'linux', ptyProvider: { spawn: () => ({ pid: 0, write(data) { writes.push(data); }, resize() {}, kill() {},
                onData(listener) { events.on('data', listener); return { dispose: () => { events.off('data', listener); } }; },
                onExit(listener) { events.on('exit', listener); return { dispose: () => { events.off('exit', listener); } }; } }) } });
        const rpc = new RpcHandlerManager({ scopePrefix: machine.id, localMachineId: machine.id, encryptionMode: 'plain', logger: () => {},
            authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, { machineId: machine.id,
                resolveCustodianAccountId: async () => custodian.id, resolveInstallationId: () => machine.installationId,
                resolveHomeServerIdentityId: async () => home,
                verifyMachineAdmission: async ({ context, method }) => {
                    const proof = signMachineInstallationProof({ payload: { version: 1, machineId: machine.id,
                        installationId: machine.installationId!, accountId: custodian.id, rpcAdmission: { context, method } },
                        privateKey: installation.secretKey });
                    const response = await app.inject({ method: 'POST', url: `/v1/machines/${machine.id}/admission/verify`,
                        headers: { authorization: 'Bearer authenticated-test', 'x-test-user-id': custodian.id },
                        payload: { v: 1, context, method, proof } });
                    return response.statusCode === 200;
                } }, source) });
        const registration = registerMachineTerminalRpcHandlers({ rpcHandlerManager: rpc, deps: { serverId: home,
            resolveHostHomeServerIdentityId: async () => home, env: {}, platform: 'linux', workingDirectory: '/home/custodian',
            accessPolicy: { kind: 'osUser' }, sessionManager: sessions,
            agentIsolation: { managedHappierBinaryPath: '/opt/happier/cli/current/happier', read: () => ({ enabled: true,
                memberProvisioning: 'linuxUsersV1', status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' },
                workspaceRoots: [identity.workspaceRoot] }), readMember: input => preparation.members.read(input) } } });
        const receiver = { id: 'shared-shell-daemon', data: { clientType: 'machine-scoped', userId: custodian.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId,
            accountStoredContentCompatibility: evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilitySocketAuthV1({
                accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            })) }, timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => rpc.handleRequest(request) }) };
        const io = createSocketRoomDiscoveryHarness(async room => room === receiver.id || room.startsWith(`rpc:${custodian.id}:`)
            ? [receiver] : []);
        const invoke = async (actorAccountId: string, method: string, callParams: unknown) => {
            const admitted = await resolveMachineAdmission({ actorAccountId, machineId: machine.id, rpcMethod: method, requireOnline: true });
            expect(admitted).toMatchObject({ kind: 'admitted' });
            if (admitted.kind !== 'admitted') throw new Error('Expected real Machine admission');
            return forwardRpcCall({ scope: 'machine', io, targetUserId: custodian.id, method: `${machine.id}:${method}`, callParams,
                callerAuthority: 'present_user', machineAdmission: { actorAccountId, custodianAccountId: custodian.id,
                    machineId: machine.id, installationId: admitted.installationId!, role: admitted.role, encryptionMode: 'plain' } });
        };
        try {
            expect(await invoke(member.id, RPC_METHODS.DAEMON_TERMINAL_LIST, { machineShell: true })).toMatchObject({ ok: true,
                result: { ok: true, machineShell: { ok: true, cwd: identity.workspaceRoot } } });
            // Without the native launcher nothing starts as the custodian instead (6680a305b42). The launch as the
            // grantee's own system user is proven in the CLI: rpcHandlers.terminal.memberIdentity.composed.test.ts.
            expect(await invoke(member.id, RPC_METHODS.DAEMON_TERMINAL_ENSURE, { terminalKey: 'member-shell' }))
                .toMatchObject({ ok: true, result: { ok: false, error: 'agent_isolation_unavailable' } });
            expect(sessions.list()).toEqual([]);
            expect(await invoke(custodian.id, RPC_METHODS.DAEMON_TERMINAL_ENSURE, { terminalKey: 'custodian-shell' }))
                .toMatchObject({ ok: true, result: { ok: true } });
            const foreign = sessions.list().find(terminal => terminal.terminalKey === 'custodian-shell');
            expect(await invoke(member.id, RPC_METHODS.DAEMON_TERMINAL_STREAM_INPUT,
                { terminalId: foreign!.terminalId, event: { t: 'text', text: 'must-not-run' } }))
                .toMatchObject({ ok: true, result: { ok: false, code: 'terminal_forbidden' } });
            expect(writes).toEqual([]);
        } finally {
            events.emit('exit', { exitCode: 0 }); registration.dispose(); sessions.dispose();
            await app.close(); vi.restoreAllMocks();
        }
    });

    it.skipIf(process.platform !== 'linux')('admits a real Use grant through Home and links neither foreign roots nor its own folder directly', async () => {
        const custodian = await db.account.create({ data: { id: 'requester', encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { id: 'member-a', encryptionMode: 'plain' } });
        const custodianToken = await createAccountTokenForTests(custodian.id, { kind: 'account', authority: 'present_user' });
        const memberToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app);
        registerExternalActionRoutes(app);
        let homeVerifications = 0;
        const homeVerificationResults: { status: number; data: unknown }[] = [];
        const homeRootVerificationResults: { status: number; data: unknown }[] = [];
        syncNativeActive.value = true;
        onTestFinished(async () => { syncNativeActive.value = false; syncNative.reset(); await app.close(); });
        const setup = await createRequesterWorkspaceSyncFixture({ role: 'use', socketIo: syncSocketIo,
            readHomePost: async (url, body, config) => {
                if (url.endsWith('/v1/machines/machine/admission/verify')) {
                    const response = await app.inject({ method: 'POST', url: '/v1/machines/machine/admission/verify',
                        headers: { authorization: `Bearer ${custodianToken}` }, payload: body });
                    homeVerifications++;
                    homeVerificationResults.push({ status: response.statusCode, data: response.json() });
                    return { status: response.statusCode, data: response.json() };
                }
                if (!url.endsWith('/execution-authorization/verify')) return undefined;
                const headers = Object.fromEntries(Object.entries(config?.headers ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
                const response = await app.inject({ method: 'POST', url: new URL(url).pathname,
                    headers, payload: body });
                homeRootVerificationResults.push({ status: response.statusCode, data: response.json() });
                return { status: response.statusCode, data: response.json() };
            } });
        const { installed } = setup;
        const machine = await db.machine.create({ data: { id: installed.machineId, accountId: custodian.id,
            installationId: installed.installation.installationId,
            installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installed.installation.privateKey, 'base64url')), active: true,
            metadata: encodePlainMachineStoredContent({ host: 'shared-sync', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/custodian', happyHomeDir: '/home/custodian/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1,
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: installed.machineId,
            principal: { kind: 'account', accountId: member.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        const rpcMethod = RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE;
        const receiver = { id: 'shared-sync-daemon', data: { clientType: 'machine-scoped', userId: custodian.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId,
            accountStoredContentCompatibility: evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilitySocketAuthV1({
                accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            })) }, timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => setup.rpc.handleRequest(request) }) };
        const io = createSocketRoomDiscoveryHarness(async room => room === receiver.id || room.startsWith(`rpc:${custodian.id}:`) ? [receiver] : []);
        const invoke = async (rawRequest: typeof setup.request) => {
            const request = WorkspaceSyncRelationshipCreateRpcRequestV1Schema.parse(rawRequest);
            const admission = await resolveMachineAdmission({ actorAccountId: member.id, machineId: installed.machineId, rpcMethod, requireOnline: true });
            expect(admission).toMatchObject({ kind: 'admitted', actorAccountId: member.id, custodianAccountId: custodian.id, role: 'use' });
            if (admission.kind !== 'admitted') throw new Error('Expected real Use Sync admission');
            const envelope = { v: 1 as const, requestId: request.operationId,
                target: { kind: 'machine' as const, machineId: machine.id }, input: request.actionInput };
            expect(await resolveExternalActionExecutionMachineAdmissionInTx(db, { actorAccountId: member.id,
                machineId: machine.id, actionId: 'workspace.sync.relationship.create', envelope,
                callerAuthority: 'present_user' })).toMatchObject({ kind: 'admitted', role: 'use' });
            const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('workspace.sync.relationship.create'),
                headers: { authorization: `Bearer ${memberToken}` },
                payload: { v: 1, machineId: machine.id, envelope } });
            expect(issued.statusCode, issued.body).toBe(200);
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root,
                purpose: { kind: 'machine_rpc', method: rpcMethod, params: request }, credentials: await encodeRequesterCredentials(setup.credentials),
                ...installationRecipientFixture({ publicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installed.installation.privateKey, 'base64url')) }), randomBytes: tweetnacl.randomBytes });
            const result = await forwardRpcCall({ scope: 'machine', io, targetUserId: custodian.id, method: `${installed.machineId}:${rpcMethod}`, callParams: request,
                callerAuthority: 'present_user', createCallerInputAuthorization: async () => authorization, originalActionEnvelope: envelope,
                machineAdmission: { actorAccountId: member.id, custodianAccountId: custodian.id, machineId: installed.machineId,
                    installationId: admission.installationId!, role: admission.role, encryptionMode: 'plain' } });
            expect(homeVerificationResults).toEqual(expect.arrayContaining([{ status: 200, data: { v: 1, ok: true } }]));
            expect(homeRootVerificationResults, JSON.stringify({ result, diagnostics: setup.rpcDiagnostics,
                homeRootVerificationResults })).toEqual(expect.arrayContaining([expect.objectContaining({ status: 200 })]));
            return result;
        };
        const rowsBeforeForeignRequests = structuredClone(setup.rows);
        await expect(filesystem.readFile(join(setup.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await invoke({ ...setup.request, operationId: 'foreign-source', actionInput: {
            ...setup.request.actionInput, sourceWorkspaceRefId: setup.custodianRef.id } }))
            .toMatchObject({ ok: true, result: { errorCode: 'workspace_ref_not_ready' } });
        const foreignTarget = await invoke({ ...setup.request, operationId: 'foreign-target', actionInput: {
            ...setup.request.actionInput, targetPath: setup.custodianRef.rootPath } });
        expect(foreignTarget, JSON.stringify(setup.rpcDiagnostics))
            .toMatchObject({ ok: true });
        expect(foreignTarget, JSON.stringify(foreignTarget)).toHaveProperty('result.failureCause.errorCode', 'workspace_private_checkout_review_required');
        expect(setup.rows).toEqual(rowsBeforeForeignRequests);
        expect(setup.custodianRows).toEqual(setup.custodianBefore);
        await expect(filesystem.stat(setup.custodianRef.rootPath)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(filesystem.readFile(join(setup.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
        // Can use materializes its own folder through Project Open. A direct link keeps the destination's Manage
        // requirement (createProductionDaemonWorkspaceSyncRuntime.requester.composed.test.ts names the refusal).
        expect(await invoke(setup.request)).not.toHaveProperty('result.created');
        const graph = setup.rows.find(row => row.key.kind === 'relationship-graph');
        if (graph) expect(graph.content).toMatchObject({ v: { value: { relationships: [] } } });
        expect(setup.custodianRows).toEqual(setup.custodianBefore);
        await expect(filesystem.readFile(join(setup.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.skipIf(process.platform !== 'linux')('syncs a real Manage grant natively outside its member root on a separate-users Machine', async () => {
        // MEMBER-LIVE-1115: Manage keeps native placement (requiresRequesterWorkspaceCapture); a
        // separate-users policy must not route it into member private-checkout review.
        await db.machine.deleteMany({ where: { id: { in: ['machine', 'target-parent'] } } });
        await db.account.deleteMany({ where: { id: { in: ['requester', 'member-a'] } } });
        const custodian = await db.account.create({ data: { id: 'requester', encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { id: 'member-a', encryptionMode: 'plain' } });
        const custodianToken = await createAccountTokenForTests(custodian.id, { kind: 'account', authority: 'present_user' });
        const memberToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app);
        registerExternalActionRoutes(app);
        syncNativeActive.value = true;
        onTestFinished(async () => { syncNativeActive.value = false; syncNative.reset(); await app.close(); });
        const setup = await createRequesterWorkspaceSyncFixture({ role: 'manage', separateUsers: true, socketIo: syncSocketIo,
            readHomePost: async (url, body, config) => {
                if (url.endsWith('/v1/machines/machine/admission/verify')) {
                    const response = await app.inject({ method: 'POST', url: '/v1/machines/machine/admission/verify',
                        headers: { authorization: `Bearer ${custodianToken}` }, payload: body });
                    return { status: response.statusCode, data: response.json() };
                }
                if (!url.endsWith('/execution-authorization/verify')) return undefined;
                const headers = Object.fromEntries(Object.entries(config?.headers ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
                const response = await app.inject({ method: 'POST', url: new URL(url).pathname, headers, payload: body });
                return { status: response.statusCode, data: response.json() };
            } });
        const { installed } = setup;
        const machine = await db.machine.create({ data: { id: installed.machineId, accountId: custodian.id,
            installationId: installed.installation.installationId,
            installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installed.installation.privateKey, 'base64url')), active: true,
            metadata: encodePlainMachineStoredContent({ host: 'shared-sync', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/custodian', happyHomeDir: '/home/custodian/.happier' }),
            daemonState: encodePlainMachineStoredContent({ status: 'running' }),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1,
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: installed.machineId,
            principal: { kind: 'account', accountId: member.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        const rpcMethod = RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE;
        const receiver = { id: 'shared-sync-daemon', data: { clientType: 'machine-scoped', userId: custodian.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId,
            accountStoredContentCompatibility: evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilitySocketAuthV1({
                accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            })) }, timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => setup.rpc.handleRequest(request) }) };
        const io = createSocketRoomDiscoveryHarness(async room => room === receiver.id || room.startsWith(`rpc:${custodian.id}:`) ? [receiver] : []);
        const request = WorkspaceSyncRelationshipCreateRpcRequestV1Schema.parse(setup.request);
        const admission = await resolveMachineAdmission({ actorAccountId: member.id, machineId: installed.machineId, rpcMethod, requireOnline: true });
        expect(admission).toMatchObject({ kind: 'admitted', actorAccountId: member.id, custodianAccountId: custodian.id, role: 'manage' });
        if (admission.kind !== 'admitted') throw new Error('Expected real Manage Sync admission');
        const envelope = { v: 1 as const, requestId: request.operationId,
            target: { kind: 'machine' as const, machineId: machine.id }, input: request.actionInput };
        const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('workspace.sync.relationship.create'),
            headers: { authorization: `Bearer ${memberToken}` }, payload: { v: 1, machineId: machine.id, envelope } });
        expect(issued.statusCode, issued.body).toBe(200);
        const root = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
        const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root,
            purpose: { kind: 'machine_rpc', method: rpcMethod, params: request }, credentials: await encodeRequesterCredentials(setup.credentials),
            ...installationRecipientFixture({ publicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installed.installation.privateKey, 'base64url')) }), randomBytes: tweetnacl.randomBytes });
        expect(setup.targetPath.startsWith(`${setup.member.workspaceRoot}/`)).toBe(false);
        const result = await forwardRpcCall({ scope: 'machine', io, targetUserId: custodian.id, method: `${installed.machineId}:${rpcMethod}`, callParams: request,
            callerAuthority: 'present_user', createCallerInputAuthorization: async () => authorization, originalActionEnvelope: envelope,
            machineAdmission: { actorAccountId: member.id, custodianAccountId: custodian.id, machineId: installed.machineId,
                installationId: admission.installationId!, role: admission.role, encryptionMode: 'plain' } });
        expect(result, JSON.stringify(setup.rpcDiagnostics)).toMatchObject({ ok: true, result: { v: 1, created: true,
            sourceWorkspaceRefId: setup.sourceRef.id, targetWorkspaceRefId: setup.targetRef.id } });
        expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
        expect(setup.custodianRows).toEqual(setup.custodianBefore);
    });

    it.skipIf(process.platform !== 'linux').each([
        { foreignSource: false, previewOnly: false, scenario: 'previews and retires the retained requester copy through MCP and real Home with an owned SOURCE' },
        { foreignSource: true, previewOnly: false, scenario: 'previews and retires the retained requester copy through MCP and real Home with a shared SOURCE' },
        { foreignSource: false, previewOnly: true, scenario: 'uses requester custody for preview on an owned SOURCE without a retained capture' },
        { foreignSource: true, previewOnly: true, scenario: 'uses requester custody for preview instead of sending a share holder down a custodian-only route' },
        { foreignSource: true, previewOnly: false, separateTargetOwner: true, scenario: 'previews and retires the retained requester copy when SOURCE and TARGET belong to two other people' },
        { foreignSource: true, previewOnly: true, accessChangedOn: 'source', scenario: 'refuses preview once the requester can no longer manage the shared SOURCE' },
        { foreignSource: true, previewOnly: true, accessChangedOn: 'target', scenario: 'refuses preview once the requester can no longer manage the shared TARGET, whatever the SOURCE owner may do there' },
        { foreignSource: true, previewOnly: false, conflictInspect: true, scenario: 'shows a Sync conflict to the person who linked the folders when SOURCE and TARGET belong to two other people' },
        { foreignSource: true, previewOnly: false, conflictInspect: true, encryptedRequester: true, scenario: 'shows a Sync conflict to an encrypted person who linked the folders of two other people' },
        { foreignSource: true, previewOnly: false, conflictInspect: true, encryptedRequester: true, encryptedOwner: 'target', scenario: 'settles a Sync conflict when the TARGET owner is encrypted too' },
        { foreignSource: true, previewOnly: false, conflictInspect: true, encryptedRequester: true, encryptedOwner: 'source', scenario: 'settles a Sync conflict when the SOURCE owner is encrypted too' },
        { foreignSource: false, previewOnly: false, currentRequester: 'remove-files', scenario: 'retires a fresh Manage-grant copy with files using current requester custody after the Worker Session stops' },
        { foreignSource: false, previewOnly: false, currentRequester: 'keep-files', scenario: 'retires a fresh Manage-grant copy keeping files using current requester custody' },
    ])('$scenario', async ({ foreignSource, previewOnly, conflictInspect, encryptedRequester, encryptedOwner, currentRequester, separateTargetOwner, accessChangedOn }) => {
        const targetHasOwnCustodian = conflictInspect || separateTargetOwner;
        const removesFiles = !previewOnly && !conflictInspect && currentRequester !== 'keep-files';
        await db.machine.deleteMany({ where: { id: { in: ['machine', 'target-parent'] } } });
        await db.account.deleteMany({ where: { id: { in: ['requester', 'member-a'] } } });
        const requesterSecret = encryptedRequester ? tweetnacl.randomBytes(32) : undefined;
        const requesterEncryption = requesterSecret ? { type: 'legacy' as const, secret: requesterSecret } : null;
        const requester = await db.account.create({ data: { id: 'member-a', ...(requesterSecret ? { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(requesterSecret)).publicKey, deriveEd25519KeyPair(requesterSecret)),
        } : { publicKey: null, encryptionMode: 'plain' }) } });
        if (requesterSecret) await enrollE2eeFixtureAccount(requester.id, requesterSecret);
        const custodian = await db.account.create({ data: { id: 'requester', publicKey: null, encryptionMode: 'plain' } });
        const targetCustodian = targetHasOwnCustodian ? await db.account.create({ data: { encryptionMode: 'plain' } }) : custodian;
        const requesterToken = await createAccountTokenForTests(requester.id, { kind: 'account', authority: 'present_user' });
        const custodianToken = await createAccountTokenForTests(custodian.id, { kind: 'account', authority: 'present_user' });
        const targetCustodianToken = targetHasOwnCustodian
            ? await createAccountTokenForTests(targetCustodian.id, { kind: 'account', authority: 'present_user' }) : custodianToken;
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app);
        registerProjectAccountRowRoutes(app);
        registerAccountSignInRoutes(app);
        if (currentRequester || encryptedRequester) registerAccountEncryptionRoutes(app);
        if (removesFiles) registerProjectTrustRoutes(app);
        // An encrypted person's question is stored at the real Home, sealed to them; the computer can't open it again.
        if (encryptedRequester) {
            artifactsRoutes(app);
            onTestFinished(async () => { await db.artifact.deleteMany({ where: { accountId: requester.id } }); });
        }
        let projectRowsAtHome = false;
        let actionDaemon: ReturnType<typeof createAuthenticatedFakeSocket> | undefined;
        const actionIo = createSocketRoomDiscoveryHarness(async room => actionDaemon && (room === actionDaemon.id
            || room === `rpc:${actionDaemon.data?.userId}:${actionDaemon.data?.machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`) ? [actionDaemon] : []);
        registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: actionIo }) });
        // Work that runs on another person's Machine holds the sign-in the Home made for that Machine.
        const hostedToken = foreignSource ? (await app.inject({ method: 'POST', url: ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
            headers: { authorization: `Bearer ${requesterToken}` }, payload: { machineId: 'machine' } })).json<{ token: string }>().token : undefined;
        syncNativeActive.value = true;
        onTestFinished(async () => { syncNativeActive.value = false; syncNative.reset(); await app.close(); });
        const forwarded: SocketRpcRequestPayload[] = [];
        let targetMaterializationDirectory: string | undefined;
        let sentReview: Readonly<{ packet: SocketRpcRequestPayload; send: (packet: SocketRpcRequestPayload) => Promise<unknown> }> | undefined;
        let retirementReadAuthorization: ExternalActionExecutionAuthorizationV1 | undefined;
        let approvedRemovalAttack: ((packet: SocketRpcRequestPayload, send: (packet: SocketRpcRequestPayload) => Promise<unknown>) => Promise<void>) | undefined;
        let approvedCopyAttackForwarded = false;
        let approvedCopyAttackOutcome: Readonly<{ errorCode?: unknown; forwarded: number; bytesPreserved: boolean }> | undefined;
        const httpPosts: string[] = [];
        const homeCarriers: unknown[] = [];
        let targetOffline = false;
        const previewRowReaders: string[] = [];
        let recordPreviewRows = false;
        const homeVerifications: { path: string; status: number; method?: string; writerPhase?: string; errorCode?: string; code?: string;
            effectAction?: string; rowKey?: unknown; rootAction?: string; approvalDecision?: string }[] = [];
        const compatibility = evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilitySocketAuthV1({
            accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
        }));
        const installedToken = await createAccountTokenForTests(foreignSource ? custodian.id : requester.id,
            { kind: 'terminal', authority: 'account_automation' });
        const creationSignIn = currentRequester ? await inTx(tx => createAccountSignInInTx(tx, {
            accountId: requester.id, kind: 'account', method: 'key_challenge',
        })) : undefined;
        const creationToken = creationSignIn ? await auth.createToken(requester.id, undefined, {
            kind: 'account', authority: 'present_user', signIn: { existing: creationSignIn },
        }) : requesterToken;
        const targetSessionDirectories = new Set<string>();
        let requesterActionSettings: Readonly<Record<string, unknown>> | undefined;
        const setup = await createRequesterWorkspaceSyncFixture({ role: 'manage', socketIo: syncSocketIo,
            installedCredentials: { token: installedToken, encryption: encryptedOwner === 'source' ? { type: 'legacy', secret: tweetnacl.randomBytes(32) } : null },
            sourceResourceMode: encryptedOwner === 'source' ? 'e2ee' : 'plain', targetResourceMode: encryptedOwner === 'target' ? 'e2ee' : 'plain',
            requesterCredentials: { token: creationToken, encryption: requesterEncryption }, accountMode: encryptedRequester ? 'e2ee' : 'plain',
            sourceCustodianAccountId: foreignSource ? custodian.id : requester.id, targetCustodianAccountId: targetCustodian.id,
            remoteTarget: true, workerCleanCopy: !conflictInspect, remoteSeed: true, resolutionTransfer: conflictInspect,
            withRetainedCopyRemoval: removesFiles,
            readTargetSessionDirectories: () => targetSessionDirectories,
            readHomeGet: async (url, config) => {
                const path = new URL(url).pathname;
                if (path === '/v2/account/settings' && requesterActionSettings) return { status: 200, data: { version: 100, content: requesterSecret
                    ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', payload: { actionsSettingsV1: requesterActionSettings },
                        material: { type: 'legacy', secret: requesterSecret, contentRoot: deriveAccountContentRootV2(requesterSecret) }, randomBytes: tweetnacl.randomBytes,
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) }
                    : { t: 'plain', v: { actionsSettingsV1: requesterActionSettings } } } };
                if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
                    return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
                }
                const encryptionRead = currentRequester ? projectRowsAtHome && path === '/v1/account/encryption'
                    : encryptedRequester && (path === '/v1/account/encryption/currentness' || path.startsWith('/v1/artifacts/'));
                if (!encryptionRead) return undefined;
                const response = await app.inject({ method: 'GET', url: path + new URL(url).search,
                    headers: Object.fromEntries(Object.entries(config?.headers ?? {})
                        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')) });
                homeVerifications.push({ path, status: response.statusCode });
                return { status: response.statusCode, data: response.json() };
            },
            prepareActiveServerDirectory: async activeServerDir => {
                if (activeServerDir.includes('/target-parent/')) targetMaterializationDirectory = join(activeServerDir, 'workspace-sync', 'materialization');
            },
            forwardHomeRpc: async function forwardHomeRpc(payload, receive, authenticatedToken, continuation) {
                if (!payload || typeof payload !== 'object' || !('method' in payload) || typeof payload.method !== 'string') {
                    throw new Error('Missing physical Machine RPC');
                }
                const params = 'params' in payload ? payload.params : undefined;
                const signed = 'externalActionExecution' in payload
                    ? ExternalActionMachineRpcExecutionV1Schema.safeParse(payload.externalActionExecution) : null;
                if (signed?.success && signed.data.authorization.binding.actionId === 'approval.request.decide') {
                    retirementReadAuthorization = signed.data.authorization;
                }
                if (signed?.success && payload.method === `target-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE}`
                    && approvedRemovalAttack) {
                    const attack = approvedRemovalAttack;
                    approvedRemovalAttack = undefined;
                    await attack(payload, packet => forwardHomeRpc(packet, receive, authenticatedToken));
                }
                if (signed?.success && payload.method === `target-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT}`) {
                    sentReview ??= { packet: payload, send: packet => forwardHomeRpc(packet, receive, authenticatedToken) };
                }
                const authorization = params && typeof params === 'object' && 'executionAuthorization' in params
                    ? ExternalActionExecutionAuthorizationV1Schema.safeParse(params.executionAuthorization) : undefined;
                if (authorization?.success && authorization.data.binding.actionId === 'approval.request.decide') {
                    retirementReadAuthorization = authorization.data;
                }
                const isTarget = payload.method.startsWith('target-parent:');
                const destination = isTarget ? target : source;
                const daemon = createAuthenticatedFakeSocket({ id: `preview-${destination.id}`, data: {
                    clientType: 'machine-scoped', userId: destination.accountId, machineId: destination.id,
                    verifiedMachineInstallationId: destination.installationId, accountStoredContentCompatibility: compatibility,
                }, timeout: () => ({ emitWithAck: async (_event: string, packet: SocketRpcRequestPayload) => {
                    forwarded.push(packet); return receive(packet);
                } }) });
                const io = createSocketRoomDiscoveryHarness(async room => room === daemon.id
                    || room === `rpc:${destination.accountId}:${payload.method}` ? isTarget && targetOffline ? [] : [daemon] : []);
                const actor = authenticatedToken ? authenticatedToken === custodianToken || targetHasOwnCustodian && authenticatedToken === installedToken
                    ? custodian : requester
                    : targetHasOwnCustodian && 'workspaceSyncSeedRouting' in payload ? targetCustodian
                        : source.accountId === custodian.id ? custodian : requester;
                const callerToken = actor === custodian ? custodianToken : actor === targetCustodian ? targetCustodianToken : requesterToken;
                const caller = Object.assign(createAuthenticatedFakeSocket({ id: 'preview-source', data: {
                    clientType: authenticatedToken ? 'user-scoped' : 'machine-scoped', userId: actor.id,
                    ...(!authenticatedToken ? targetHasOwnCustodian && actor === targetCustodian
                        ? { machineId: target.id, verifiedMachineInstallationId: target.installationId }
                        : { machineId: source.id, verifiedMachineInstallationId: source.installationId } : {}),
                    authTokenKind: 'account', authAuthority: 'present_user',
                    accountStoredContentCompatibility: compatibility,
                } }), { handshake: { auth: { token: callerToken } } });
                let disconnectContinuation: (() => void) | undefined;
                if (continuation && 'continuation' in payload && payload.continuation === true) {
                    caller.emit.mockImplementation((event: string, frame: unknown) => continuation.deliver('source', event, frame));
                    const selectRoom = io.to.bind(io);
                    Object.assign(io, { to: (room: string) => ({
                        ...selectRoom(room),
                        emit: (event: string, frame: unknown) => {
                            if (room === caller.id) continuation.deliver('source', event, frame);
                            else if (room === daemon.id) continuation.deliver('target', event, frame);
                        },
                    }) });
                    registerSocketRpcHandlers({ userId: destination.accountId, socket: daemon as unknown as Socket, io });
                    disconnectContinuation = continuation.bind((peer, frame) => {
                        const socket = peer === 'source' ? caller : daemon;
                        socket.handlers.get(SOCKET_RPC_EVENTS.CONTINUATION)?.(frame);
                    });
                }
                registerSocketRpcHandlers({ userId: actor.id, socket: caller as unknown as Socket, io });
                const callback = vi.fn();
                try {
                    await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, payload, callback);
                    const result: unknown = callback.mock.calls[0]?.[0];
                    if (result && typeof result === 'object' && 'workspaceSyncSeedCarrier' in result) homeCarriers.push(result.workspaceSyncSeedCarrier);
                    return result;
                } finally {
                    disconnectContinuation?.();
                }
            },
            readHomePost: async (url, body, config) => {
                const path = new URL(url).pathname;
                httpPosts.push(path);
                // No Session carries this approval's creation tag.
                if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
                if (recordPreviewRows && path.startsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`)) {
                    const bearer = config?.headers?.Authorization;
                    previewRowReaders.push(config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] ? 'action'
                        : (foreignSource ? !!bearer && isOtherComputerSignIn(bearer.slice('Bearer '.length))
                            : bearer === `Bearer ${requesterToken}` || bearer === `Bearer ${installedToken}`) ? 'requester' : 'other');
                }
                if (!path.endsWith('/admission/verify') && !path.startsWith('/v1/actions/') && path !== ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1
                    && !(projectRowsAtHome && path.startsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`))
                    && !(encryptedRequester && (path === '/v1/artifacts' || path.startsWith('/v1/artifacts/')))
                    && !(removesFiles && path.startsWith(`${PROJECT_TRUST_ROUTE_V1}/`))) return undefined;
                const headers = path.endsWith('/admission/verify')
                    ? { authorization: `Bearer ${path.includes('/target-parent/') ? targetCustodianToken : foreignSource ? custodianToken : requesterToken}` }
                    : Object.fromEntries(Object.entries(config?.headers ?? {})
                        .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
                const response = await app.inject({ method: 'POST', url: path, headers, payload: body });
                const data: unknown = response.json();
                let signedReadBinding;
                const authorizationToken = config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
                if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read` && typeof authorizationToken === 'string') {
                    const { auth } = await import('@/app/auth/auth');
                    signedReadBinding = await auth.verifyExternalActionExecutionAuthorization(authorizationToken);
                    if (signedReadBinding) retirementReadAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
                        v: 1, token: authorizationToken, binding: signedReadBinding,
                    });
                }
                const routing = body && typeof body === 'object' && 'workspaceSyncSourceWriterTargetRouting' in body
                    ? WorkspaceSyncSourceWriterTargetRoutingV1Schema.safeParse(body.workspaceSyncSourceWriterTargetRouting) : null;
                homeVerifications.push({ path, status: response.statusCode,
                    ...(signedReadBinding ? { rootAction: signedReadBinding.actionId,
                        approvalDecision: signedReadBinding.approvalDecisionAdmission?.decision } : {}),
                    ...(typeof config?.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] === 'string'
                        ? { effectAction: config.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] } : {}),
                    ...(path.startsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/`) && body && typeof body === 'object' && 'key' in body
                        ? { rowKey: body.key } : {}),
                    ...(body && typeof body === 'object' && 'method' in body && typeof body.method === 'string' ? { method: body.method } : {}),
                    ...(routing?.success ? { writerPhase: routing.data.target.phase } : {}),
                    ...(data && typeof data === 'object' && 'code' in data && typeof data.code === 'string' ? { code: data.code } : {}),
                    ...(data && typeof data === 'object' && 'errorCode' in data && typeof data.errorCode === 'string'
                        ? { errorCode: data.errorCode } : data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
                            ? { errorCode: data.error } : {}) });
                return { status: response.statusCode, data };
            } });
        // The installed none-credential codec reads its own saved credential,
        // as a real daemon does; requester keys are never supplied to SOURCE.
        await writeStoredCredentialsForServerId(setup.installed.serverId, setup.installed.bootstrap.credentials);
        const machineData = { active: true, metadata: encodePlainMachineStoredContent({ host: 'preview', platform: 'linux',
            homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier', happyCliVersion: 'test' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
                externalActionExecutionAuthorization: { protocolVersions: [1] }, requesterExecutionIsolation: { protocolVersions: [1] } } };
        const sealedMachine = (sealed: typeof setup.targetResource) => sealed
            ? { metadata: sealed.metadata, dataEncryptionKey: decodeBase64(sealed.ownerDataEncryptionKey) } : {};
        for (const [owner, sealed] of [[custodian, setup.sourceResource], [targetCustodian, setup.targetResource]] as const) {
            if (sealed) await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(sealed.ownerPublicKey) } });
        }
        const source = await db.machine.create({ data: { ...machineData, id: setup.installed.machineId,
            accountId: foreignSource ? custodian.id : requester.id, installationId: setup.installed.installation.installationId,
            installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.installed.installation.privateKey, 'base64url')),
            installationXWingPublicKey: installationXWingPublicKeyFixture(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.installed.installation.privateKey, 'base64url'))), ...sealedMachine(setup.sourceResource) } });
        const target = await db.machine.create({ data: { ...machineData, id: 'target-parent', accountId: targetCustodian.id,
            installationId: setup.targetInstallation.installationId,
            installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.targetInstallation.privateKey, 'base64url')),
            installationXWingPublicKey: installationXWingPublicKeyFixture(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.targetInstallation.privateKey, 'base64url'))), ...sealedMachine(setup.targetResource) } });
        // Only the socket transport is substituted: Home's real dispatcher and
        // forwarder mint and stamp the packet received by the SOURCE owner.
        actionDaemon = createAuthenticatedFakeSocket({ id: 'preview-action-source', data: {
            clientType: 'machine-scoped', userId: source.accountId, machineId: source.id,
            verifiedMachineInstallationId: source.installationId, accountStoredContentCompatibility: compatibility,
        }, timeout: () => ({ emitWithAck: async (_event: string, packet: SocketRpcRequestPayload) => {
            forwarded.push(packet);
            return setup.installed.rpcHandlerManager.handleRequest(packet, undefined, 'authenticated_home_socket');
        } }) });
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: targetCustodian.id, machineId: target.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        if (foreignSource) expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: source.id,
            principal: { kind: 'account', accountId: requester.id }, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        for (const [machine, owner, sealed] of [[source, custodian, setup.sourceResource], [target, targetCustodian, setup.targetResource]] as const) {
            if (!sealed) continue;
            const census = await inTx(tx => readMachineRecipientCensusInTx(tx, { actorAccountId: owner.id, machineId: machine.id }));
            if ('kind' in census) throw new Error(census.code);
            // The share was saved before Accounts enrolled, as in the link case below.
            await db.machineKeyEnvelope.create({ data: { machineId: machine.id, recipientAccountId: requester.id,
                machineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!,
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(sealed.requesterPublicKey),
                encryptedDataKey: decodeBase64(sealed.requesterDataEncryptionKey) } });
        }
        // This scenario creates a new owned copy. The general Sync fixture
        // starts with an existing empty destination, which has no copy receipt.
        await filesystem.rmdir(setup.targetPath);
        const request = WorkspaceSyncRelationshipCreateRpcRequestV1Schema.parse(setup.request);
        const requesterCredentials = { token: requesterToken, encryption: requesterEncryption };
        const createLink = async () => {
            const prepared = await setup.prepareInvocation(request);
            const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('workspace.sync.relationship.create'),
                headers: { authorization: `Bearer ${creationToken}` }, payload: { v: 1, machineId: source.id, envelope: prepared.envelope } });
            expect(issued.statusCode, issued.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            return await setup.executeNativeRelationshipAction(await setup.prepareInvocation(request, { envelope: prepared.envelope, authorization }));
        };
        // An encrypted person's device seals the whole request itself, as the App does.
        const linkTarget = { kind: 'machine' as const, machineId: source.id };
        if (encryptedRequester) await setup.prepareActionIngress();
        const created = encryptedRequester ? await dispatchOriginalAccountAction({ actionId: 'workspace.sync.relationship.create',
            requestId: request.operationId, input: request.actionInput, target: linkTarget, credentials: requesterCredentials,
            serverHttpBaseUrl: setup.installed.serverHttpBaseUrl, serverIdentityId: setup.installed.homeServerIdentityId, authority: 'present_user',
            invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' }, presentUserConfirmation: {
                actionId: 'workspace.sync.relationship.create', requestId: request.operationId, accountId: requester.id,
                serverId: setup.installed.homeServerIdentityId, target: linkTarget,
                inputDigest: computeActionInputApprovalDigestV1('workspace.sync.relationship.create', request.actionInput) } } }) : await createLink();
        const bootstrapRequests = await Promise.all(forwarded.filter(packet =>
            packet.method === `target-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`).map(async packet => {
            const routing = packet.workspaceSyncSourceWriterTargetRouting ?? packet.workspaceSyncTargetRouting;
            if (!routing || typeof packet.params !== 'string') return { method: packet.method, contentUnavailable: true };
            const content = await openWorkspaceSyncTargetContent({ ciphertext: packet.params,
                installation: setup.targetInstallation, machineId: 'target-parent', method: packet.method, routing });
            if (!content) return { method: packet.method, contentUnavailable: true };
            const decoded = await socketRpcCodec.decodeRequestParams(content, packet.params, packet.method);
            const parsed = WorkspaceSyncTargetBootstrapPrepareV1Schema.safeParse(decoded.params);
            return parsed.success ? { method: packet.method, targetBootstrap: parsed.data.targetBootstrap,
                replacementApprovalPresent: parsed.data.targetReplacementApproval !== undefined,
                replacementReceiptPresent: parsed.data.targetReplacementApprovalReceiptId !== undefined,
                replacementConsequences: parsed.data.targetReplacementApproval?.consequences }
                : { method: packet.method, invalidBootstrap: true };
        }));
        expect(created, JSON.stringify({ created, bootstrapRequests, home: homeVerifications.filter(entry => entry.status !== 200),
            sent: forwarded.map(packet => packet.method) })).toMatchObject({ ok: true, result: { created: true } });
        expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
        const graphRow = setup.rows.find(row => row.key.kind === 'relationship-graph');
        if (graphRow?.content?.t !== (encryptedRequester ? 'encrypted' : 'plain')) throw new Error('Missing committed requester relationship');
        const graph = graphRow.content.t === 'plain' ? ProjectAccountRelationshipGraphV1Schema.parse(graphRow.content.v.value)
            : await readProjectAccountRows({ credentials: requesterCredentials, serverId: setup.installed.homeServerIdentityId,
                serverHttpBaseUrl: setup.installed.serverHttpBaseUrl, selection: { kinds: ['workspace-ref', 'relationship-graph'] } });
        if (!graph.relationships[0]) throw new Error('Missing committed relationship');
        const features = FeaturesResponseSchema.parse({ features: {},
            capabilities: { serverIdentity: { serverIdentityId: setup.installed.homeServerIdentityId } } });
        // Before it runs an approved Ask, the computer asks its Home once more who it is.
        const answerHomeIdentity = () => {
            const outsideFetch = globalThis.fetch;
            vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
                ['/v1/features', '/v1/features/authenticated'].includes(new URL(input instanceof Request ? input.url : input).pathname)
                    ? Response.json(features) : await outsideFetch(input, init));
            onTestFinished(() => { vi.stubGlobal('fetch', outsideFetch); });
        };
        if (conflictInspect) {
            const inspectConflict = (preview?: Readonly<{ workspaceRefId: string; expected: WorkspaceSyncEntryExpectationV1 }>,
                asked: Readonly<{ surface: 'ui' | 'mcp'; authority: 'present_user' | 'account_automation' }> = { surface: 'ui', authority: 'present_user' }) =>
                dispatchOriginalAccountAction({ actionId: 'workspace.sync.conflict.inspect', requestId: randomUUID(),
                    input: { controllerMachineId: source.id, workspaceRefId: setup.sourceRef.id, path: 'payload.txt', ...(preview ? { preview } : {}) },
                    target: { kind: 'machine', machineId: source.id }, credentials: requesterCredentials,
                    serverHttpBaseUrl: setup.installed.serverHttpBaseUrl, serverIdentityId: setup.installed.homeServerIdentityId,
                    authority: asked.authority, invocation: { ...asked, caller: { kind: 'host' } } });
            const readConflict = async (preview?: Parameters<typeof inspectConflict>[0]) => {
                const execution = await inspectConflict(preview);
                if (!execution.ok) throw new Error(JSON.stringify(execution));
                return WorkspaceSyncConflictInspectRpcResultV1Schema.parse(execution.result);
            };
            const beforeInspect = forwarded.length;
            await filesystem.writeFile(join(setup.targetPath, 'payload.txt'), 'different target version');
            recordPreviewRows = true;
            const inspected = await readConflict();
            expect(inspected).toMatchObject({ path: 'payload.txt', coverage: { complete: true } });
            expect(inspected.versions).toHaveLength(2);
            // An MCP client of the same person, signed in as the App is, sees the same two versions.
            const askedByTool = await inspectConflict(undefined, { surface: 'mcp', authority: 'account_automation' });
            expect(askedByTool, JSON.stringify(askedByTool)).toMatchObject({ ok: true, result: { versions: inspected.versions } });
            const targetVersion = inspected.versions.find(version => version.endpointWorkspaceRefIds.includes(setup.targetRef.id));
            expect(targetVersion?.entry).toMatchObject({ kind: 'file' });
            const preview = await readConflict({ workspaceRefId: setup.targetRef.id, expected: targetVersion!.entry });
            expect(preview.versions).toEqual(expect.arrayContaining([expect.objectContaining({
                preview: { workspaceRefId: setup.targetRef.id,
                    preview: expect.objectContaining({ status: 'text', text: 'different target version' }) },
            })]));
            // The other computer can't open an encrypted person's rows, so it uses what it keeps for their link.
            expect([...new Set(previewRowReaders)]).toEqual(encryptedRequester ? [] : ['requester']);
            recordPreviewRows = false;
            expect(forwarded.slice(beforeInspect)).toEqual(expect.arrayContaining([
                RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_ENTRY_OBSERVE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_FILE_READ,
            ].map(method => expect.objectContaining({ method: `target-parent:${method}`,
                workspaceSyncSourceWriterTargetRouting: expect.objectContaining({ target: expect.objectContaining({ phase: 'inspect' }) }),
            }))));
            const beforeRawRead = forwarded.length;
            await expect(callExactMachineRpc({ machineId: target.id, credentials: requesterCredentials,
                serverUrl: setup.installed.serverHttpBaseUrl, method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_ENTRY_OBSERVE,
                request: { relationshipId: graph.relationships[0].relationshipId, workspaceRefId: setup.targetRef.id, path: 'payload.txt' },
            })).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN', failureCause: { phase: 'rpc.admission.machine' } });
            expect(forwarded).toHaveLength(beforeRawRead);
            const dispatchAsPerson = (actionId: 'workspace.sync.conflict.resolve' | 'approval.request.decide', input: unknown,
                asked: Readonly<{ surface: 'ui' | 'mcp'; authority: 'present_user' | 'account_automation' }> = { surface: 'ui', authority: 'present_user' }) =>
                dispatchOriginalAccountAction({ actionId, requestId: randomUUID(), input,
                    target: { kind: 'machine', machineId: source.id }, credentials: requesterCredentials,
                    serverHttpBaseUrl: setup.installed.serverHttpBaseUrl, serverIdentityId: setup.installed.homeServerIdentityId,
                    authority: asked.authority, invocation: { ...asked, caller: { kind: 'host' } }, onRequesterSessionCredentialDisclosure: () => true });
            // The person settles the conflict they see, first with the SOURCE version and then with the TARGET one.
            const settle = async (from: string, to: string, { keepBoth = false, proposed = false, beforeAsking = async () => {} } = {}) => {
                const { versions, preservationOptions } = await readConflict();
                const expectedAt = (workspaceRefId: string) => {
                    const entry = versions.find(version => version.endpointWorkspaceRefIds.includes(workspaceRefId))?.entry;
                    if (!entry) throw new Error('Missing version');
                    return { workspaceRefId, expected: entry };
                };
                const alternatives = (preservationOptions ?? []).flatMap(option => option.status === 'available' && option.source.workspaceRefId === to
                    ? [{ source: option.source, destination: option.destination, consequence: option.consequence }] : []);
                await beforeAsking();
                return await dispatchAsPerson('workspace.sync.conflict.resolve', { controllerMachineId: source.id, hubWorkspaceRefId: setup.sourceRef.id, path: 'payload.txt',
                    ...(keepBoth ? { strategy: 'keep_both', alternatives } : { strategy: 'use_source' }), source: expectedAt(from),
                    targets: [expectedAt(to)], relationshipIds: [graph.relationships[0]!.relationshipId] },
                proposed ? { surface: 'mcp', authority: 'account_automation' } : undefined);
            };
            expect(await settle(setup.sourceRef.id, setup.targetRef.id)).toMatchObject({ ok: true,
                result: { endpoints: [{ workspaceRefId: setup.targetRef.id, status: 'applied' }] } });
            expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
            await filesystem.writeFile(join(setup.targetPath, 'payload.txt'), 'the version to keep');
            // The chosen version's computer goes offline after the person looked: nothing changes, and the answer says why.
            expect(await settle(setup.targetRef.id, setup.sourceRef.id, { beforeAsking: async () => { targetOffline = true; } })).toMatchObject({ ok: true,
                result: { endpoints: [{ workspaceRefId: setup.sourceRef.id, status: 'offline' }] } });
            targetOffline = false;
            expect(await filesystem.readFile(join(setup.sourceRef.rootPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
            // Home opens one way for these bytes, from the linking computer to the one that holds the chosen version.
            const endpointIds = new Map([[source.id, 'a'.repeat(64)], [target.id, 'b'.repeat(64)]]);
            for (const [id, endpointId] of endpointIds) {
                const { operationProtocolCapabilities: advertised } = await db.machine.findUniqueOrThrow({ where: { id }, select: { operationProtocolCapabilities: true } });
                await db.machine.update({ where: { id }, data: { operationProtocolCapabilities: {
                    ...(advertised && typeof advertised === 'object' && !Array.isArray(advertised) ? advertised : {}),
                    irohMachineEndpoint: { protocolVersions: [1], endpointId, directAddresses: ['127.0.0.1:7777'] } } } });
            }
            expect(await settle(setup.targetRef.id, setup.sourceRef.id)).toMatchObject({ ok: true,
                result: { endpoints: [{ workspaceRefId: setup.sourceRef.id, status: 'applied' }] } });
            expect(await filesystem.readFile(join(setup.sourceRef.rootPath, 'payload.txt'), 'utf8')).toBe('the version to keep');
            expect(homeCarriers).toEqual([expect.objectContaining({ endpoint: { endpointId: endpointIds.get(target.id), directAddresses: ['127.0.0.1:7777'] },
                grant: expect.objectContaining({ payload: expect.objectContaining({ accountId: targetCustodian.id, scope: { kind: 'bounded_transfer', mode: 'carrier' },
                    iroh: { operationKind: 'finite_transfer', initiator: { kind: 'machine', machineId: source.id, endpointId: endpointIds.get(source.id) },
                        target: { machineId: target.id, endpointId: endpointIds.get(target.id) } } }) }) })]);
            expect(forwarded.filter(packet => packet.method === `target-parent:${RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE}`)
                .map(packet => Object.keys(packet.workspaceSyncSourceWriterTargetRouting ?? {}))).toEqual([['v', 'source', 'target', 'sourceWriter']]);
            // An MCP client only proposes; nothing changes on the other computer until the person approves.
            // "Ask" everywhere still means one question: what the person approved runs and isn't asked again.
            requesterActionSettings = { v: 1, actions: { 'workspace.sync.conflict.resolve': { enabled: true, disabledSurfaces: [], disabledPlacements: [], approvalRequiredSurfaces: ['mcp', 'ui'] } } };
            answerHomeIdentity();
            await filesystem.writeFile(join(setup.targetPath, 'payload.txt'), 'before the approval');
            const proposal = await settle(setup.sourceRef.id, setup.targetRef.id, { proposed: true });
            expect(proposal, JSON.stringify(proposal)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
            expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before the approval');
            const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(proposal.ok ? proposal.result : null);
            const beforeDecision = homeVerifications.length;
            const decided = await dispatchAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
            expect(decided, JSON.stringify({ decided, home: homeVerifications.slice(beforeDecision).filter(entry => entry.status !== 200) }))
                .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true,
                    result: { endpoints: [{ workspaceRefId: setup.targetRef.id, status: 'applied' }] } } } });
            expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('the version to keep');
            requesterActionSettings = undefined;
            // Keeping both puts the other computer's version beside the file here and the version of this one there.
            await filesystem.writeFile(join(setup.targetPath, 'payload.txt'), 'their other version');
            const keptBoth = await settle(setup.sourceRef.id, setup.targetRef.id, { keepBoth: true });
            expect(keptBoth, JSON.stringify(keptBoth)).toMatchObject({ ok: true, result: { endpoints: [{ workspaceRefId: setup.targetRef.id, status: 'applied' }],
                preserved: [{ sourceWorkspaceRefId: setup.targetRef.id, destinationWorkspaceRefId: setup.sourceRef.id, outcome: { status: 'preserved' } }] } });
            const asideName = (await filesystem.readdir(setup.sourceRef.rootPath)).filter(name => name.includes('happier-conflict'));
            expect(asideName).toHaveLength(1);
            expect(await filesystem.readFile(join(setup.sourceRef.rootPath, asideName[0]!), 'utf8')).toBe('their other version');
            expect(await filesystem.readFile(join(setup.sourceRef.rootPath, 'payload.txt'), 'utf8')).toBe('the version to keep');
            expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('the version to keep');
            // Switched off for tools, the shared computer refuses by name; allowed for them, it starts without asking.
            requesterActionSettings = { v: 1, actions: { 'workspace.sync.conflict.resolve': { enabled: true, disabledSurfaces: ['mcp'], disabledPlacements: [], approvalRequiredSurfaces: [] } } };
            expect(await settle(setup.sourceRef.id, setup.targetRef.id, { proposed: true })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
            requesterActionSettings = { v: 1, approvalWaivedSurfaces: { 'workspace.sync.conflict.resolve': ['mcp'] } };
            await filesystem.writeFile(join(setup.targetPath, 'payload.txt'), 'before the tool settles');
            expect(await settle(setup.sourceRef.id, setup.targetRef.id, { proposed: true })).toMatchObject({ ok: true, result: { status: 'accepted', machineId: source.id } });
            await vi.waitFor(async () => expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('the version to keep'), { timeout: 15_000 });
            await vi.waitFor(async () => expect((await readConflict()).versions).toHaveLength(1), { timeout: 15_000 });
            requesterActionSettings = undefined;
            // Another content policy replaces the link; it needs what the link itself needed.
            await setup.prepareActionIngress();
            const replacementPolicy = { v: 1 as const, selection: 'all_files' as const, extraIncludePatterns: [], extraIgnorePatterns: ['private/**'] };
            const replaceLink = async (replaceRelationshipId: string) => {
                const replacement = { ...request.actionInput, destinationIntent: 'use_existing' as const, replaceRelationshipId,
                    contentPolicy: { ...replacementPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(replacementPolicy) } };
                const requestId = randomUUID();
                return await dispatchOriginalAccountAction({ actionId: 'workspace.sync.relationship.replace', requestId,
                    input: replacement, target: linkTarget, credentials: requesterCredentials,
                    serverHttpBaseUrl: setup.installed.serverHttpBaseUrl, serverIdentityId: setup.installed.homeServerIdentityId, authority: 'present_user',
                    invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' }, presentUserConfirmation: {
                        actionId: 'workspace.sync.relationship.replace', requestId, accountId: requester.id,
                        serverId: setup.installed.homeServerIdentityId, target: linkTarget,
                        inputDigest: computeActionInputApprovalDigestV1('workspace.sync.relationship.replace', replacement) } } });
            };
            const replaced = await replaceLink(graph.relationships[0].relationshipId);
            expect(replaced, JSON.stringify(homeVerifications.filter(entry => entry.status !== 200).slice(-4))).toMatchObject({ ok: true, result: { created: true } });
            const replacedGraph = await readProjectAccountRows({ credentials: requesterCredentials, serverId: setup.installed.homeServerIdentityId,
                serverHttpBaseUrl: setup.installed.serverHttpBaseUrl, selection: { kinds: ['workspace-ref', 'relationship-graph'] } });
            expect(replacedGraph.relationships).toMatchObject([{ contentPolicy: { extraIgnorePatterns: ['private/**'] } }]);
            expect(replacedGraph.relationships[0]!.relationshipId).not.toBe(graph.relationships[0].relationshipId);
            expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('the version to keep');
            // With "Can use" on either computer the link and its files stay as they are.
            for (const [machine, owner] of [[target, targetCustodian], [source, custodian]] as const) {
                const setLevel = (level: 'view' | 'admin') => inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
                    principal: { kind: 'account', accountId: requester.id }, level }));
                // Neither version is taken in on either computer, not even from a review the person made before.
                await filesystem.writeFile(join(setup.targetPath, 'payload.txt'), 'only for people with full access');
                for (const [from, to] of [[setup.sourceRef.id, setup.targetRef.id], [setup.targetRef.id, setup.sourceRef.id]] as const) {
                    const unsettled = await settle(from, to, { beforeAsking: async () => { await setLevel('view'); } });
                    expect(unsettled.ok && JSON.stringify(unsettled.result).includes('"status":"applied"'), JSON.stringify(unsettled)).toBe(false);
                    expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('only for people with full access');
                    expect(await filesystem.readFile(join(setup.sourceRef.rootPath, 'payload.txt'), 'utf8')).toBe('the version to keep');
                    await setLevel('admin');
                }
                await filesystem.writeFile(join(setup.targetPath, 'payload.txt'), 'the version to keep');
                await setLevel('view');
                const refused = await replaceLink(replacedGraph.relationships[0]!.relationshipId);
                expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, failureCause: machine.id === source.id
                    ? { errorCode: 'machine_manage_required' } : { nativeErrorReason: 'home_admission_denied', httpStatus: 403 } });
                expect((await readProjectAccountRows({ credentials: requesterCredentials, serverId: setup.installed.homeServerIdentityId,
                    serverHttpBaseUrl: setup.installed.serverHttpBaseUrl, selection: { kinds: ['workspace-ref', 'relationship-graph'] } })).relationships)
                    .toEqual(replacedGraph.relationships);
                expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('the version to keep');
                await setLevel('admin');
            }
            // Without access to the TARGET the person still sees the SOURCE side, and that the other one is missing.
            await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: targetCustodian.id, machineId: target.id,
                principal: { kind: 'account', accountId: requester.id } }));
            const oneSided = await readConflict();
            expect(oneSided.coverage.complete).toBe(false);
            expect(oneSided.versions.flatMap(version => version.endpointWorkspaceRefIds)).toEqual([setup.sourceRef.id]);
            await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: source.id,
                principal: { kind: 'account', accountId: requester.id } }));
            const beforeRefusal = forwarded.length;
            expect(await inspectConflict()).toMatchObject({ ok: false });
            expect(forwarded).toHaveLength(beforeRefusal);
            return;
        }
        if (!targetMaterializationDirectory) throw new Error('Missing actual WORKER materialization directory');
        const receiptPath = workspaceSyncMaterializationReceiptPath(targetMaterializationDirectory,
            graph.relationships[0].relationshipId, graph.relationships[0].alphaWorkspaceRefId === setup.targetRef.id ? 'alpha' : 'beta');
        const receiptBefore = await filesystem.readFile(receiptPath, 'utf8');
        const receiptEvidence: unknown = JSON.parse(receiptBefore);
        expect(Boolean(receiptEvidence && typeof receiptEvidence === 'object' && 'committed' in receiptEvidence
            && receiptEvidence.committed && 'promotedTargetIdentity' in receiptEvidence && receiptEvidence.promotedTargetIdentity)).toBe(true);
        const preview = { kind: 'preview', workspace: { serverId: setup.installed.homeServerIdentityId, refId: setup.sourceRef.id },
            machineId: source.id, targetMachineId: target.id, targetWorkspaceRefId: setup.targetRef.id,
            expectedRelationship: graph.relationships[0] };
        const hostedCredentials = { token: hostedToken ?? requesterToken, encryption: null };
        const inspect = async (input: unknown, credentials = requesterCredentials) => await callExactMachineRpc({ machineId: source.id,
            credentials, serverUrl: setup.installed.serverHttpBaseUrl,
            method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT, request: input });
        const foreignCopy = setup.targetAccountRows.find(row => row.key.kind === 'workspace-ref');
        if (!foreignCopy || foreignCopy.key.kind !== 'workspace-ref') throw new Error('Missing foreign WORKER copy ref');
        if (!foreignSource) {
            expect(await inspect({ ...preview, targetWorkspaceRefId: foreignCopy.key.id })).not.toMatchObject({ ok: true });
            expect(await inspect({ ...preview, expectedRelationship: { ...graph.relationships[0], relationshipId: 'other-copy' } }))
                .not.toMatchObject({ ok: true });
            await expect(inspect(preview, { token: custodianToken, encryption: null }))
                .rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
        }
        const beforePositive = forwarded.length;
        if (previewOnly && foreignSource) {
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const token = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
            const refused = await dispatchOriginalAccountAction({ actionId: 'projects.worker.copy.inspect', input: preview,
                requestId: randomUUID(), target: { kind: 'machine', machineId: source.id }, credentials: { token, encryption: null },
                serverHttpBaseUrl: setup.installed.serverHttpBaseUrl, serverIdentityId: setup.installed.homeServerIdentityId,
                authority: 'present_user' });
            expect(refused).toMatchObject({ ok: false });
            expect(forwarded.slice(beforePositive)).toEqual([]);
            // Regression control for a share holder sent down a custodian-only route.
            await expect(inspect(preview)).rejects.toMatchObject({ rpcErrorCode: 'RPC_FORBIDDEN' });
        }
        const executePreviewViaMcp = async (input = preview): Promise<unknown> => {
            const { mcp } = runWithServerHttpBaseUrl(setup.installed.serverHttpBaseUrl, () => createExternalMcpServer({
                credentials: hostedCredentials, machineId: source.id, daemonControlTarget: null,
                serverFeaturesSnapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
                    capabilities: { serverIdentity: { serverIdentityId: setup.installed.homeServerIdentityId } } }) },
            }));
            const client = new Client({ name: 'requester-copy-preview', version: '1' });
            const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
            await mcp.connect(serverTransport);
            try {
                await client.connect(clientTransport);
                const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
                    actionId: 'projects.worker.copy.inspect', input,
                } }));
                const content = reply.content.find(entry => entry.type === 'text');
                if (content?.type !== 'text') throw new Error('Missing MCP copy preview result');
                return JSON.parse(content.text);
            } finally { await client.close(); await mcp.close(); }
        };
        recordPreviewRows = previewOnly;
        if (previewOnly && !foreignSource) {
            await executePreviewViaMcp({ ...preview, expectedRelationship: { ...preview.expectedRelationship,
                relationshipId: 'no-retained-capture' } });
            expect([...new Set(previewRowReaders)]).toEqual(['requester']);
            return;
        }
        const seedRows = async (token: string, rows: readonly ProjectAccountRowV1[]) => {
            const unique = [...new Map(rows.map(row => [buildProjectAccountRowPhysicalKeyV1(row.key), row])).values()];
            if (!unique.some(row => row.key.kind === 'relationship-graph')) unique.push({ key: { kind: 'relationship-graph' },
                revision: 0, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [] } } } });
            const response = await app.inject({ method: 'POST', url: `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`,
                headers: { authorization: `Bearer ${token}` }, payload: {
                    topologyChange: true, expectedRefs: [], mutations: unique.map(row => ({
                        key: row.key, expectedRevision: 'absent', content: row.content,
                    })),
                } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ status: 'updated' });
        };
        const readRows = async (token: string) => {
            const response = await app.inject({ method: 'POST', url: `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`,
                headers: { authorization: `Bearer ${token}` }, payload: {} });
            expect(response.statusCode).toBe(200);
            return response.json();
        };
        if (currentRequester) {
            if (!creationSignIn) throw new Error('Missing copy creation sign-in');
            expect(await inTx(tx => revokeAccountSignInInTx(tx, requester.id, creationSignIn))).toBe(true);
            await seedRows(requesterToken, setup.rows);
            await seedRows(custodianToken, setup.targetAccountRows);
            projectRowsAtHome = true;
            const before = await readRows(requesterToken);
            const targetRowsBefore = await readRows(custodianToken);
            const retire = async (removeTargetCopy?: { workspaceRefId: string; rootFingerprint: string }) => {
                const payload = { workspace: preview.workspace, machineId: source.id,
                    expectedRelationship: preview.expectedRelationship, ...(removeTargetCopy ? { removeTargetCopy } : {}) };
                const actionId = 'projects.worker.copy.retire';
                const requestId = randomUUID();
                const executionTarget = { kind: 'machine', machineId: source.id } as const;
                return dispatchOriginalAccountAction({
                    actionId, input: payload, requestId, credentials: requesterCredentials,
                    target: executionTarget, serverHttpBaseUrl: setup.installed.serverHttpBaseUrl,
                    serverIdentityId: setup.installed.homeServerIdentityId, authority: 'present_user',
                    invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
                        presentUserConfirmation: { actionId, requestId, target: executionTarget, accountId: requester.id,
                            serverId: setup.installed.homeServerIdentityId, inputDigest: computeActionInputApprovalDigestV1(actionId, payload) } },
                    onRequesterSessionCredentialDisclosure: () => true,
                });
            };
            if (currentRequester === 'remove-files') {
                targetSessionDirectories.add(setup.targetPath);
                const observed = await executePreviewViaMcp();
                expect(observed, JSON.stringify(homeVerifications.slice(-8))).toMatchObject({ ok: true, preview: {
                    targetMachineId: target.id, workspaceRefId: setup.targetRef.id,
                } });
                // The raw RPC has no Action custody to replace the revoked creation sign-in.
                await expect(inspect(preview)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_token',
                    failureCause: { phase: 'project_rows.read', errorCode: 'invalid_token', httpStatus: 401 } });
                const result = ProjectWorkerCopyInspectResultV1Schema.parse(observed);
                if (!result.ok) throw new Error('Missing fresh copy preview');
                const removeTargetCopy = { workspaceRefId: setup.targetRef.id, rootFingerprint: result.preview.rootFingerprint };
                const active = await retire(removeTargetCopy);
                expect(active, JSON.stringify({ active, home: homeVerifications.slice(-8) })).toMatchObject({
                    ok: false, errorCode: 'workspace_sync_relationship_in_use', details: { dependencies: [] },
                });
                expect(await readRows(requesterToken)).toEqual(before);
                expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
                targetSessionDirectories.clear();
                expect(await retire(removeTargetCopy)).toMatchObject({ ok: true, result: { status: 'retired' } });
                await expect(filesystem.stat(setup.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
            } else {
                const result = await retire();
                expect(result, JSON.stringify({ result, home: homeVerifications.slice(-8) })).toMatchObject({ ok: true,
                    result: { status: 'retired' } });
                expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
            }
            expect(await readRows(requesterToken)).toMatchObject({ status: 'listed', rows: expect.arrayContaining([
                expect.objectContaining({ key: { kind: 'relationship-graph' }, content: {
                    t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [] } },
                } }),
            ]) });
            expect(await readRows(custodianToken)).toEqual(targetRowsBefore);
            return;
        }
        const result = await executePreviewViaMcp();
        recordPreviewRows = false;
        expect(result).toMatchObject({ ok: true, preview: { targetMachineId: target.id, workspaceRefId: setup.targetRef.id } });
        expect(forwarded.slice(beforePositive).map(packet => packet.method)).toEqual([
            `${source.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
            `${target.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT}`,
        ]);
        if (previewOnly) {
            expect([...new Set(previewRowReaders)]).toEqual(['requester']);
            if (!accessChangedOn) return;
            // The SOURCE owner also owns the TARGET here, so only the requester's own access can refuse.
            const changed = { actorAccountId: custodian.id, machineId: accessChangedOn === 'source' ? source.id : target.id,
                principal: { kind: 'account', accountId: requester.id } } as const;
            const expectRefusedBeforeTarget = async () => {
                const before = forwarded.length;
                expect(await executePreviewViaMcp()).toMatchObject({ errorCode: expect.any(String) });
                expect(forwarded.slice(before).filter(packet => packet.method.startsWith(`${target.id}:`))).toEqual([]);
                expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
            };
            expect(await inTx(tx => setMachineAccessGrantInTx(tx, { ...changed, level: 'view' }))).toMatchObject({ kind: 'saved' });
            await expectRefusedBeforeTarget();
            await inTx(tx => removeMachineAccessGrantInTx(tx, changed));
            await expectRefusedBeforeTarget();
            return;
        }
        const workerPreview = forwarded.at(-1);
        if (!workerPreview) throw new Error('Missing retained-copy WORKER receipt');
        const writerRouting = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse(workerPreview.workspaceSyncSourceWriterTargetRouting);
        // The installed SOURCE speaking for itself, without anybody's signed request.
        const senderAdmission = SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: source.accountId,
            custodianAccountId: source.accountId, machineId: source.id, installationId: source.installationId, role: 'manage', encryptionMode: 'plain' });
        const rowsBeforeAttacks = JSON.stringify(setup.rows);
        const targetRowsBeforeAttacks = JSON.stringify(setup.targetAccountRows);
        // Replay at the genuine installed SOURCE network boundary: Home still
        // authenticates that installation, while WORKER owns retained-copy scope.
        const replay = (request: typeof preview, routing: typeof writerRouting) => runWithServerHttpBaseUrl(setup.installed.serverHttpBaseUrl,
            () => setup.installed.machine.callWorkspaceSyncTargetPhase({
            machineId: target.id, method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT,
            request, routing: routing.target, credentials: setup.installed.bootstrap.credentials,
            context: buildActionExecutorContextForRpc({ signal: new AbortController().signal, callerAuthority: 'present_user',
                machineAdmission: senderAdmission, workspaceSyncSourceWriterTargetRouting: routing, serverId: setup.installed.serverId }),
        }));
        if (foreignSource) {
            if (!sentReview) throw new Error('Missing the signed review SOURCE sent');
            const { packet, send } = sentReview;
            const execution = ExternalActionMachineRpcExecutionV1Schema.parse(packet.externalActionExecution);
            const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse(packet.workspaceSyncSourceWriterTargetRouting);
            const sendAgain = async (target: Partial<typeof routing.target>, method = packet.method) => {
                const changed = { ...routing, target: { ...routing.target, ...target } };
                const requestId = randomUUID();
                return await send({ ...packet, method, requestId, workspaceSyncSourceWriterTargetRouting: changed, externalActionExecution: { ...execution,
                    machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: execution.authorization.token,
                        requesterAccountContext: execution.authorization.requesterAccountContext, effectActionId: execution.effectActionId,
                        target: execution.target, installationId: execution.installationId, event: SOCKET_RPC_EVENTS.CALL, method, requestId,
                        params: packet.params, workspaceSyncSourceWriterTargetRouting: changed,
                        privateKey: setup.installed.installation.privateKey }) } });
            };
            expect(await sendAgain({})).toMatchObject({ ok: true });
            // A review of one link says nothing about another link of the same person, and never removes anything.
            const beforeOtherUse = forwarded.length;
            expect(await sendAgain({ operationId: 'other-copy' })).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
            expect(await sendAgain({ phase: 'remove' }, `${target.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE}`))
                .toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
            expect(forwarded).toHaveLength(beforeOtherUse);
        }
        const beforeAttacks = forwarded.length;
        await expect(replay(preview, { ...writerRouting, source: { ...writerRouting.source, sourceContext: {
            ...writerRouting.source.sourceContext, machineAdmission: { ...writerRouting.source.sourceContext.machineAdmission,
                actorAccountId: custodian.id },
        } } })).rejects.toMatchObject(separateTargetOwner ? {} : { rpcErrorCode: 'forbidden', failureCause: { phase: 'rpc.handler' } });
        // A SOURCE owner without access to the TARGET gets no further than Home.
        const reachedTarget = separateTargetOwner ? [] : [`${target.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT}`];
        expect(forwarded.slice(beforeAttacks).map(packet => packet.method)).toEqual(reachedTarget);
        await expect(replay({ ...preview, expectedRelationship: { ...preview.expectedRelationship, relationshipId: 'other-copy' } }, {
            ...writerRouting, source: { ...writerRouting.source, operationId: 'other-copy' },
            target: { ...writerRouting.target, operationId: 'other-copy' },
        })).rejects.toMatchObject(separateTargetOwner ? {} : { rpcErrorCode: 'forbidden' });
        expect(forwarded.slice(beforeAttacks).map(packet => packet.method)).toEqual([...reachedTarget, ...reachedTarget]);
        expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
        expect(JSON.stringify(setup.rows)).toBe(rowsBeforeAttacks);
        expect(JSON.stringify(setup.targetAccountRows)).toBe(targetRowsBeforeAttacks);
        expect(await filesystem.readFile(receiptPath, 'utf8')).toBe(receiptBefore);
        // A separate legitimate read verifies the same materialization receipt
        // remains usable, including its root fingerprint and measured contents.
        if (!foreignSource) expect(await inspect(preview)).toEqual(result);
        // Move the committed rows across the genuine storage boundary. From
        // here every Project row read/mutation uses Home's real authenticator
        // and disposable SQLite store, including the signed approval replay.
        await seedRows(requesterToken, setup.rows);
        if (separateTargetOwner) {
            await seedRows(custodianToken, setup.custodianRows);
            await seedRows(targetCustodianToken, setup.targetAccountRows);
        } else await seedRows(custodianToken, [...(foreignSource ? setup.custodianRows : []), ...setup.targetAccountRows]);
        const foreignRowsBeforeRetirement: unknown = await readRows(custodianToken);
        const targetOwnerRowsBeforeRetirement: unknown = await readRows(targetCustodianToken);
        projectRowsAtHome = true;
        const inspected = ProjectWorkerCopyInspectResultV1Schema.parse(result);
        if (!inspected.ok) throw new Error('Missing reviewed retained copy');
        answerHomeIdentity();
        const cleanup = runWithServerHttpBaseUrl(setup.installed.serverHttpBaseUrl, () => createExternalMcpServer({
            credentials: hostedCredentials, machineId: source.id, daemonControlTarget: null,
            serverFeaturesSnapshot: { status: 'ready', features },
        }));
        const cleanupClient = new Client({ name: 'requester-copy-retirement', version: '1' });
        const [cleanupServer, cleanupTransport] = InMemoryTransport.createLinkedPair();
        await cleanup.mcp.connect(cleanupServer);
        try {
            await runWithServerHttpBaseUrl(setup.installed.serverHttpBaseUrl, async () => {
            await cleanupClient.connect(cleanupTransport);
            // A retained preparation loan is read custody, never permission to
            // fabricate an approved retirement or delete before its graph CAS.
            const forgedRemoval = { actionReceiptId: 'unissued-copy-retirement', actionInput: {
                workspace: preview.workspace, machineId: source.id, expectedRelationship: preview.expectedRelationship,
                removeTargetCopy: { workspaceRefId: setup.targetRef.id, rootFingerprint: inspected.preview.rootFingerprint },
            } };
            const removalRouting = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ ...writerRouting,
                target: { ...writerRouting.target, phase: 'remove' } });
            await expect(setup.installed.machine.callWorkspaceSyncTargetPhase({ machineId: target.id,
                method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE, request: forgedRemoval,
                routing: removalRouting.target, credentials: setup.installed.bootstrap.credentials,
                context: buildActionExecutorContextForRpc({ signal: new AbortController().signal, callerAuthority: 'present_user',
                    machineAdmission: senderAdmission, workspaceSyncSourceWriterTargetRouting: removalRouting,
                    serverId: setup.installed.serverId }),
            })).rejects.toMatchObject({ code: 'peer_unavailable' });
            expect(await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
            const reply = CallToolResultSchema.parse(await cleanupClient.callTool({ name: 'action_execute', arguments: {
                actionId: 'projects.worker.copy.retire', input: { workspace: preview.workspace, machineId: source.id,
                    expectedRelationship: preview.expectedRelationship,
                    removeTargetCopy: { workspaceRefId: setup.targetRef.id, rootFingerprint: inspected.preview.rootFingerprint } },
            } }));
            const content = reply.content.find(entry => entry.type === 'text');
            const proposal: unknown = content?.type === 'text' ? JSON.parse(content.text) : null;
            expect(proposal).toMatchObject({ kind: 'approval_request_created', artifactId: expect.any(String) });
            if (!proposal || typeof proposal !== 'object' || !('artifactId' in proposal) || typeof proposal.artifactId !== 'string') {
                throw new Error('Missing actual MCP retirement approval');
            }
            // The real approving root is observed at the outbound network
            // boundary. A freshly SOURCE-signed changed body must still fail
            // the retained WORKER copy owner without changing its bytes.
            approvedRemovalAttack = async (packet, send) => {
                const execution = ExternalActionMachineRpcExecutionV1Schema.parse(packet.externalActionExecution);
                const before = forwarded.filter(packet => packet.method === `target-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE}`).length;
                const changed = WorkspaceSyncCommittedCopyTargetV1Schema.parse({ ...forgedRemoval, actionReceiptId: proposal.artifactId, actionInput: {
                    ...forgedRemoval.actionInput, removeTargetCopy: { ...forgedRemoval.actionInput.removeTargetCopy,
                        rootFingerprint: '0'.repeat(64) },
                } });
                const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse(packet.workspaceSyncSourceWriterTargetRouting);
                const content = createWorkspaceSyncTargetContent({ destination: { machineId: target.id,
                    installationId: setup.targetInstallation.installationId }, recipient: installationRecipientFixture({ publicKey: deriveMachineInstallationMlDsa65PublicKey(Buffer.from(setup.targetInstallation.privateKey, 'base64url')) }), method: packet.method, routing });
                const callId = randomUUID().replaceAll('-', '');
                const encodedParams = await socketRpcCodec.encodeParams(content, changed, { method: packet.method, callId });
                if (typeof packet.requestId !== 'string') throw new Error('Missing signed retirement RPC request identity');
                // Mutate and sign at the network/installation boundary, keeping
                // the genuine current approving root and its original capsule.
                const result = await send({ ...packet, params: encodedParams, externalActionExecution: { ...execution,
                    machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: execution.authorization.token,
                        requesterAccountContext: execution.authorization.requesterAccountContext,
                        effectActionId: execution.effectActionId, target: execution.target, installationId: execution.installationId,
                        event: SOCKET_RPC_EVENTS.CALL, method: packet.method, requestId: packet.requestId, params: encodedParams,
                        workspaceSyncSourceWriterTargetRouting: packet.workspaceSyncSourceWriterTargetRouting,
                        privateKey: setup.installed.installation.privateKey }),
                } });
                const returned = await socketRpcCodec.decodeResult(content, result, callId);
                approvedCopyAttackOutcome = { errorCode: returned && typeof returned === 'object' && 'errorCode' in returned
                    ? returned.errorCode : undefined,
                    forwarded: forwarded.filter(packet => packet.method === `target-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE}`).length - before,
                    bytesPreserved: await filesystem.readFile(join(setup.targetPath, 'payload.txt'), 'utf8') === 'before quiesce' };
                approvedCopyAttackForwarded = true;
            };
            // A paired CLI credential cannot mint an approval root, even when
            // its caller claims present-user authority. The Account app session
            // below represents the person reviewing the proposal.
            const requesterCliToken = await createAccountTokenForTests(requester.id,
                { kind: 'terminal', authority: 'account_automation' });
            const sourceServersDir = cliConfiguration.serversDir;
            let cliCredentials;
            try {
                Object.assign(cliConfiguration, { serversDir: join(setup.installed.directory, 'approval-cli-profiles') });
                await writeCredentialsTokenOnlyForServerId(setup.installed.serverId, { token: requesterCliToken });
                cliCredentials = await readStoredCredentialsForServerId(setup.installed.serverId);
            } finally { Object.assign(cliConfiguration, { serversDir: sourceServersDir }); }
            expect(cliCredentials).toMatchObject({ encryption: null, credentialProvenance: 'stored_session' });
            if (!cliCredentials) throw new Error('Missing signed-in requester CLI credentials');
            const approvalStore = createCliApprovalsArtifactStore({ credentials: requesterCredentials,
                serverId: setup.installed.serverId, serverHttpBaseUrl: setup.installed.serverHttpBaseUrl });
            const beforeDecision = await approvalStore.approvalsGet({ artifactId: proposal.artifactId });
            const rawApproval = setup.approvalArtifacts.get(proposal.artifactId);
            expect(beforeDecision, JSON.stringify({ stored: Boolean(rawApproval),
                storedKeys: rawApproval ? Object.keys(rawApproval) : [], owner: rawApproval?.ownerAccountId,
                posts: httpPosts.slice(-8) })).toMatchObject({ status: 'open' });
            const beforeTerminalDecision = homeVerifications.length;
            const terminalDecision = await dispatchOriginalAccountAction({
                actionId: 'approval.request.decide', input: { artifactId: proposal.artifactId, decision: 'approve' },
                requestId: `terminal-approve-real-home-retire-${foreignSource}`,
                target: { kind: 'machine', machineId: source.id }, credentials: cliCredentials,
                serverHttpBaseUrl: setup.installed.serverHttpBaseUrl,
                serverIdentityId: setup.installed.homeServerIdentityId, authority: 'present_user',
                invocation: { surface: 'cli', authority: 'present_user', caller: { kind: 'host' } },
                onRequesterSessionCredentialDisclosure: () => true,
            });
            expect(terminalDecision).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false });
            expect(homeVerifications.slice(beforeTerminalDecision)).toContainEqual(expect.objectContaining({ status: 403 }));
            expect(await approvalStore.approvalsGet({ artifactId: proposal.artifactId })).toMatchObject({ status: 'open' });
            const beforeReplay = homeVerifications.length;
            const decision = await dispatchOriginalAccountAction({
                actionId: 'approval.request.decide', input: { artifactId: proposal.artifactId, decision: 'approve' },
                requestId: `approve-real-home-retire-${foreignSource}`,
                target: { kind: 'machine', machineId: source.id }, credentials: requesterCredentials,
                serverHttpBaseUrl: setup.installed.serverHttpBaseUrl,
                serverIdentityId: setup.installed.homeServerIdentityId, authority: 'present_user',
                invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
                onRequesterSessionCredentialDisclosure: () => true,
            });
            const afterDecision = await approvalStore.approvalsGet({ artifactId: proposal.artifactId });
            expect(decision, JSON.stringify({ errorCode: 'errorCode' in decision ? decision.errorCode : undefined,
                artifactStatus: afterDecision?.status, artifactExecutionCode: afterDecision?.execution?.errorCode,
                artifactExecutionDetails: afterDecision?.execution?.details,
                homeRefusals: homeVerifications.slice(beforeReplay).filter(row => row.status !== 200),
                artifactFailureCause: afterDecision?.execution && 'failureCause' in afterDecision.execution ? afterDecision.execution.failureCause : undefined,
                approvedCopyAttackOutcome })).toMatchObject({ ok: true,
                result: { status: 'executed', execution: { ok: true, result: { status: 'retired' } } } });
            // Removing files opens the copy's own setup first, so the approval reads exactly these two rows.
            expect(homeVerifications.slice(beforeReplay).filter(row => row.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`)).toMatchObject([
                { status: 200, rowKey: { kind: 'workspace-ref', id: setup.targetRef.id } },
                { status: 200, rowKey: { kind: 'project-organization', projectKey: setup.sourceRef.id } },
            ]);
            if (!retirementReadAuthorization) throw new Error('Missing genuine approved replay authorization');
            expect(retirementReadAuthorization.binding.actionId).toBe('approval.request.decide');
            expect(retirementReadAuthorization.binding.approvalDecisionAdmission).toEqual({
                artifactId: proposal.artifactId, decision: 'approve',
            });
            const mutationPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`;
            const mutation = { topologyChange: true, expectedRefs: [], mutations: [{
                key: { kind: 'workspace-ref', serverId: setup.installed.homeServerIdentityId, id: setup.sourceRef.id },
                expectedRevision: 1, content: null,
            }] };
            const deniedMutation = await app.inject({ method: 'POST', url: mutationPath, payload: mutation,
                headers: createExternalActionAuthorizedRequestHeaders({ authorization: retirementReadAuthorization,
                    effectActionId: retirementReadAuthorization.binding.actionId,
                    target: retirementReadAuthorization.binding.target, installationId: setup.installed.installation.installationId,
                    method: 'POST', path: mutationPath, body: mutation, privateKey: setup.installed.installation.privateKey }),
            });
            expect(deniedMutation.statusCode).toBe(401);
            expect(approvedCopyAttackForwarded).toBe(true);
            // The approval covers its exact input, so a changed removal is refused before it reaches the files.
            expect(approvedCopyAttackOutcome).toEqual({ errorCode: 'RPC_FORBIDDEN', forwarded: 1, bytesPreserved: true });
            await expect(filesystem.stat(setup.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
            const requesterRows = await readRows(requesterToken);
            expect(requesterRows).toMatchObject({ status: 'listed', rows: expect.arrayContaining([
                expect.objectContaining({ key: { kind: 'relationship-graph' }, content: {
                    t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [] } },
                } }),
            ]) });
            expect((await setup.fixture.parent.workspaceSync.controller.list())
                .filter(status => status.relationshipId === preview.expectedRelationship.relationshipId && status.state === 'watching')).toEqual([]);
            expect(await readRows(custodianToken)).toEqual(foreignRowsBeforeRetirement);
            expect(await readRows(targetCustodianToken)).toEqual(targetOwnerRowsBeforeRetirement);
            });
        } finally { await cleanupClient.close(); await cleanup.mcp.close(); }
        if (foreignSource) {
            expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: source.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            const beforeFreshRead = forwarded.length;
            const beforeFreshAdmission = homeVerifications.length;
            expect(await executePreviewViaMcp()).toMatchObject({ errorCode: 'machine_manage_required' });
            expect(forwarded.slice(beforeFreshRead)).toEqual([]);
            expect(homeVerifications.slice(beforeFreshAdmission)).toContainEqual(expect.objectContaining({
                path: '/v1/actions/projects.worker.copy.inspect/execution-authorization', status: 403, errorCode: 'credential_scope_denied',
            }));
        }
    });

    it.skipIf(process.platform !== 'linux')('refuses an encrypted person a link between two shared computers before anything reaches the destination', async () => {
        // These fixed IDs belong only to the preceding disposable native fixture.
        await db.machine.deleteMany({ where: { id: { in: ['machine', 'target-parent'] } } });
        await db.account.deleteMany({ where: { id: { in: ['requester', 'member-a'] } } });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app); registerExternalActionRoutes(app);
        let custodianToken = '';
        const homeCalls: { method: unknown; status: number; error?: unknown; responseValid: boolean;
            destinationMachineMatches?: boolean; destinationInstallationMatches?: boolean }[] = [];
        syncNativeActive.value = true;
        onTestFinished(async () => { syncNativeActive.value = false; syncNative.reset(); await app.close(); });
        const setup = await createRequesterWorkspaceSyncFixture({ role: 'manage', socketIo: syncSocketIo,
            remoteTarget: true, accountMode: 'e2ee', targetResourceMode: 'e2ee',
            targetCustodianAccountId: 'requester', workerCleanCopy: true,
            forwardHomeRpc: async (payload, receive) => {
                if (!payload || typeof payload !== 'object' || !('method' in payload) || typeof payload.method !== 'string') {
                    throw new Error('The installed source did not send a Machine RPC packet');
                }
                const compatibility = evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilitySocketAuthV1({
                    accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
                }));
                const daemon = createAuthenticatedFakeSocket({ id: 'encrypted-sync-target', data: { clientType: 'machine-scoped',
                    userId: custodian.id, machineId: target.id, verifiedMachineInstallationId: target.installationId,
                    accountStoredContentCompatibility: compatibility }, timeout: () => ({ emitWithAck: async (_event: string, packet: SocketRpcRequestPayload) => receive(packet) }) });
                const method = payload.method;
                const io = createSocketRoomDiscoveryHarness(async room => room === daemon.id || room === `rpc:${custodian.id}:${method}` ? [daemon] : []);
                const caller = Object.assign(createAuthenticatedFakeSocket({ id: 'encrypted-sync-source', data: {
                    clientType: 'machine-scoped', userId: custodian.id, machineId: source.id,
                    verifiedMachineInstallationId: source.installationId, authTokenKind: 'account', authAuthority: 'present_user',
                    accountStoredContentCompatibility: compatibility,
                } }), { handshake: { auth: { token: custodianToken } } });
                registerSocketRpcHandlers({ userId: custodian.id, socket: caller as unknown as Socket, io });
                const callback = vi.fn();
                await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, payload, callback);
                expect(callback).toHaveBeenCalledTimes(1);
                return callback.mock.calls[0]?.[0];
            },
            readHomePost: async (url, body, config) => {
                const path = new URL(url).pathname;
                if (path.endsWith('/admission/verify')) {
                    const response = await app.inject({ method: 'POST', url: path,
                        headers: { authorization: `Bearer ${custodianToken}` }, payload: body });
                    const data: unknown = response.json();
                    const parsed = MachineAdmissionVerifyResponseV1Schema.safeParse(data);
                    homeCalls.push({ method: body && typeof body === 'object' && 'method' in body ? body.method : undefined,
                        status: response.statusCode, responseValid: parsed.success,
                        ...(parsed.success ? { destinationMachineMatches: parsed.data.destinationInstallation?.machineId === target.id,
                            destinationInstallationMatches: parsed.data.destinationInstallation?.installationId === target.installationId } : {}),
                        ...(data && typeof data === 'object' && 'error' in data ? { error: data.error } : {}) });
                    return { status: response.statusCode, data };
                }
                if (!path.endsWith('/execution-authorization/verify')) return undefined;
                const headers = Object.fromEntries(Object.entries(config?.headers ?? {})
                    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
                const response = await app.inject({ method: 'POST', url: path, headers, payload: body });
                return { status: response.statusCode, data: response.json() };
            } });
        const resource = setup.targetResource;
        const sourceResource = setup.sourceResource;
        if (!resource || !sourceResource) throw new Error('The encrypted Machines did not produce their recipient material');
        expect(sourceResource.ownerPublicKey).toEqual(resource.ownerPublicKey);
        expect(sourceResource.requesterPublicKey).toEqual(resource.requesterPublicKey);
        const custodian = await db.account.create({ data: { id: 'requester', encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(resource.ownerPublicKey) } });
        const member = await db.account.create({ data: { id: 'member-a', encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(resource.requesterPublicKey) } });
        custodianToken = await createAccountTokenForTests(custodian.id, { kind: 'account', authority: 'present_user' });
        const memberToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user' });
        const source = await db.machine.create({ data: { id: setup.installed.machineId, accountId: custodian.id,
            installationId: setup.installed.installation.installationId,
            installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.installed.installation.privateKey, 'base64url')), installationXWingPublicKey: installationXWingPublicKeyFixture(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.installed.installation.privateKey, 'base64url'))), active: true,
            metadata: sourceResource.metadata, dataEncryptionKey: decodeBase64(sourceResource.ownerDataEncryptionKey),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] },
                externalActionExecutionAuthorization: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        const target = await db.machine.create({ data: { id: 'target-parent', accountId: custodian.id,
            installationId: setup.targetInstallation.installationId,
            installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.targetInstallation.privateKey, 'base64url')), installationXWingPublicKey: installationXWingPublicKeyFixture(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.targetInstallation.privateKey, 'base64url'))), active: true,
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] },
                externalActionExecutionAuthorization: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
            metadata: resource.metadata, dataEncryptionKey: decodeBase64(resource.ownerDataEncryptionKey) } });
        for (const machine of [source, target]) expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id, machineId: machine.id, principal: { kind: 'account', accountId: member.id }, level: 'admin' })))
            .toMatchObject({ kind: 'saved' });
        for (const [machine, material] of [[source, sourceResource], [target, resource]] as const) {
            const census = await inTx(tx => readMachineRecipientCensusInTx(tx, { actorAccountId: custodian.id, machineId: machine.id }));
            if ('kind' in census) throw new Error(census.code);
            // This journey starts from a share saved before Accounts enrolled; new shares go only to an enrolled key.
            await db.machineKeyEnvelope.create({ data: { machineId: machine.id, recipientAccountId: member.id,
                machineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!,
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(material.requesterPublicKey),
                encryptedDataKey: decodeBase64(material.requesterDataEncryptionKey) } });
        }
        expect(await resolveMachineAdmission({ actorAccountId: member.id, machineId: target.id,
            rpcMethod: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT, requireOnline: true }))
            .toMatchObject({ kind: 'admitted', role: 'manage', encryptionMode: 'e2ee' });
        expect(await readMachineDevcontainerWorkspaceSyncEndpointInTx(db, { accountServerId: await getOrCreateServerIdentityId(),
            machineId: target.id, rootPath: setup.targetPath, operation: { actorAccountId: member.id,
                callerAuthority: 'present_user', rpcMethod: RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE } }))
            .toMatchObject({ machineId: target.id, installationId: target.installationId });
        const request = WorkspaceSyncRelationshipCreateRpcRequestV1Schema.parse(setup.request);
        const prepared = await setup.prepareInvocation(request);
        expect(prepared.envelope.v).toBe(2);
        const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('workspace.sync.relationship.create'),
            headers: { authorization: `Bearer ${memberToken}` },
            payload: { v: 1, machineId: source.id, envelope: prepared.envelope } });
        expect(issued.statusCode, issued.body).toBe(200);
        const root = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
        const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root,
            purpose: { kind: 'machine_rpc', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE, params: request },
            credentials: await encodeRequesterCredentials(setup.credentials), accountProofKeys: resolveAccountProofKeys(setup.credentials),
            ...installationRecipientFixture({ publicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(setup.installed.installation.privateKey, 'base64url')) }), randomBytes: tweetnacl.randomBytes });
        const rowsBeforeRefusal = structuredClone(setup.rows);
        // This request brings none of the link's rows. The computer has no key for this person's Account, so the
        // link ends before anything reaches the destination.
        const refused = await setup.executeRelationshipAction({ request, envelope: prepared.envelope, authorization });
        expect(refused).toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable' });
        expect(homeCalls).toEqual([]);
        expect(setup.rows).toEqual(rowsBeforeRefusal);
        expect(setup.custodianRows).toEqual(setup.custodianBefore);
        await expect(filesystem.readFile(join(setup.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each([1, 2] as const)('binds a normal Sync writer to its real shared Manage TARGET with an opaque V%s Home root', async version => {
        const custodianKeys = tweetnacl.box.keyPair();
        const custodian = await db.account.create({ data: version === 1 ? { encryptionMode: 'plain' }
            : { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(custodianKeys.publicKey) } });
        const material = { type: 'dataKey' as const, machineKey: tweetnacl.randomBytes(32) };
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey;
        const actor = await db.account.create({ data: version === 1 ? { encryptionMode: 'plain' } : {
            encryptionMode: 'e2ee', ...createSignedAccountContentBinding(contentPublicKey) } });
        const sourceKeys = installationKeyPairFixture(), targetKeys = installationKeyPairFixture();
        const machineKey = tweetnacl.randomBytes(32);
        const createMachine = (keys: typeof sourceKeys) => db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
            installationId: randomUUID(), installationMlDsa65PublicKey: keys.publicKey, active: true,
            metadata: version === 2 ? 'opaque-metadata' : encodePlainMachineStoredContent({ host: 'sync-host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/custodian', happyHomeDir: '/home/custodian/.happier' }),
            daemonState: version === 2 ? 'opaque-daemon-state' : encodePlainMachineStoredContent({ status: 'running' }),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1, dataEncryptionKey: version === 1 ? new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'))
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey, recipientPublicKey: custodianKeys.publicKey, randomBytes: tweetnacl.randomBytes })) } });
        const source = await createMachine(sourceKeys), target = await createMachine(targetKeys);
        for (const machine of [source, target]) expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: custodian.id, machineId: machine.id, principal: { kind: 'account', accountId: actor.id }, level: 'admin' })))
            .toMatchObject({ kind: 'saved' });
        if (version === 2) for (const machine of [source, target]) {
            const census = await inTx(tx => readMachineRecipientCensusInTx(tx, { actorAccountId: custodian.id, machineId: machine.id }));
            if ('kind' in census) throw new Error(census.code);
            // This read/custody journey starts from a retained predecessor tuple;
            // fresh writes require a current PQ recipient rather than a LEGACY wrap.
            await db.machineKeyEnvelope.create({ data: {
                machineId: machine.id, recipientAccountId: actor.id,
                machineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!,
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey),
                encryptedDataKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy',
                    dataKey: machineKey, recipientPublicKey: contentPublicKey, randomBytes: tweetnacl.randomBytes })),
            } });
        }
        const admitted = await resolveMachineAdmission({ actorAccountId: actor.id, machineId: source.id, requiredRole: 'manage' });
        if (admitted.kind !== 'admitted') throw new Error('Shared source Manage admission missing');
        const { kind: _kind, ...sourceAdmission } = admitted;
        const actorToken = await createAccountTokenForTests(actor.id, { kind: 'account', authority: 'present_user' });
        const custodianToken = await createAccountTokenForTests(custodian.id, { kind: 'account', authority: 'present_user' });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        machinesRoutes(app); registerExternalActionRoutes(app); onTestFinished(() => app.close());
        const targetAdmission = await resolveMachineAdmission({ actorAccountId: actor.id, machineId: target.id, requiredRole: 'manage' });
        if (targetAdmission.kind !== 'admitted') throw new Error('Shared TARGET Manage admission missing');
        const { kind: _targetKind, ...targetContext } = targetAdmission;
        const directAdmission = { context: targetContext, method: `${target.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}` };
        const directProof = MachineInstallationProofPayloadV1Schema.parse({ version: 1, accountId: custodian.id,
            machineId: target.id, installationId: target.installationId, rpcAdmission: directAdmission });
        const preflight = await app.inject({ method: 'POST', url: `/v1/machines/${target.id}/admission/verify`,
            headers: { authorization: `Bearer ${custodianToken}` }, payload: { v: 1, ...directAdmission,
                proof: signMachineInstallationProof({ payload: directProof, privateKey: targetKeys.secretKey }) } });
        expect(preflight.statusCode, preflight.body).toBe(200);
        const homeId = await getOrCreateServerIdentityId();
        const requestId = randomUUID();
        const selectedTarget = { kind: 'machine' as const, machineId: source.id };
        const content = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const input = { v: 1, sourceWorkspaceRefId: 'requester-source', targetMachineId: target.id, targetPath: '/requester/target',
            mode: 'mirror_exactly', purpose: 'worker_clean_copy', destinationIntent: 'materialize_from_source_workspace',
            contentPolicy: { ...content, policyDigest: computeWorkspaceSyncPolicyDigest(content) } };
        const envelope = version === 1 ? { v: 1 as const, requestId, target: selectedTarget, input }
            : sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), binding: { serverIdentityId: homeId, accountId: actor.id,
                actionId: 'workspace.sync.relationship.create', requestId, target: selectedTarget,
                authentication: { kind: 'account', tokenEpoch: actor.tokenEpoch } }, input, material, randomBytes: tweetnacl.randomBytes,
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
        expect(await resolveExternalActionExecutionMachineAdmissionInTx(db, { actorAccountId: actor.id,
            machineId: source.id, actionId: 'workspace.sync.relationship.create', envelope,
            callerAuthority: 'present_user' })).toMatchObject({ kind: 'admitted', role: 'manage' });
        const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('workspace.sync.relationship.create'),
            headers: { authorization: `Bearer ${actorToken}` }, payload: { v: 1, machineId: source.id, envelope } });
        expect(issued.statusCode, issued.body).toBe(200);
        const root = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
        const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1,
            source: { v: 1, phase: 'prepare', operationId: requestId, accountServerId: homeId,
                sourceMachineId: source.id, sourceRootPath: '/requester/source', originalActionEnvelope: envelope,
                sourceContext: { machineAdmission: sourceAdmission, callerAuthority: 'present_user' } },
            sourceWriter: { machineId: source.id, installationId: source.installationId },
            target: { v: 1, phase: 'preflight', operationId: requestId, accountServerId: homeId,
                targetMachineId: target.id, targetRootPath: input.targetPath } });
        const verify = (selected = routing, authorization = root, privateKey = sourceKeys.secretKey) => {
            const method = `${selected.target.targetMachineId}:${selected.target.phase === 'preflight'
                ? RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT : RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`;
            const rpcAdmission = { context: sourceAdmission, method, workspaceSyncSourceWriterTargetRouting: selected, callerInputAuthorization: authorization };
            const payload = MachineInstallationProofPayloadV1Schema.parse({ version: 1, accountId: custodian.id,
                machineId: source.id, installationId: source.installationId, rpcAdmission });
            return app.inject({ method: 'POST', url: `/v1/machines/${source.id}/admission/verify`,
                headers: { authorization: `Bearer ${custodianToken}` }, payload: { v: 1, ...rpcAdmission,
                    proof: signMachineInstallationProof({ payload, privateKey }) } });
        };
        expect((await verify(routing, { ...root, token: 'forged-root' })).statusCode).toBe(403);
        expect((await verify(routing, root, targetKeys.secretKey)).statusCode).toBe(403);
        expect((await verify({ ...routing, source: { ...routing.source, operationId: randomUUID() } })).statusCode).toBe(403);
        expect((await verify({ ...routing, source: { ...routing.source, originalActionEnvelope: { ...envelope, requestId: randomUUID() } } })).statusCode).toBe(403);
        expect((await verify({ ...routing, target: { ...routing.target, targetMachineId: randomUUID() } })).statusCode).toBe(403);
        if (version === 1) expect((await verify({ ...routing, target: { ...routing.target, targetRootPath: '/custodian/private' } })).statusCode).toBe(403);
        for (const selected of [routing, { ...routing, target: { ...routing.target, phase: 'prepare' as const } }]) {
            const result = await verify(selected);
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ v: 1, ok: true, destinationInstallation: { machineId: target.id,
                installationId: target.installationId, installationMlDsa65PublicKey: Buffer.from(targetKeys.publicKey).toString('base64url') } });
        }
        const method = `${target.id}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`;
        const compatibility = evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilitySocketAuthV1({
            accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
        }));
        const forwarded: SocketRpcRequestPayload[] = [];
        const daemon = createAuthenticatedFakeSocket({ id: `sync-target-${version}`, data: { clientType: 'machine-scoped',
            userId: custodian.id, machineId: target.id, verifiedMachineInstallationId: target.installationId,
            accountStoredContentCompatibility: compatibility }, timeout: () => ({ emitWithAck: async (_event, packet: SocketRpcRequestPayload) => {
                forwarded.push(packet); return { v: 1, kind: 'empty' };
            } }) });
        const io = createSocketRoomDiscoveryHarness(async room => room === daemon.id || room === `rpc:${custodian.id}:${method}` ? [daemon] : []);
        const caller = Object.assign(createAuthenticatedFakeSocket({ id: `sync-source-${version}`, data: {
            clientType: 'machine-scoped', userId: custodian.id, machineId: source.id,
            verifiedMachineInstallationId: source.installationId, authTokenKind: 'account', authAuthority: 'present_user',
            accountStoredContentCompatibility: compatibility,
        } }), { handshake: { auth: { token: custodianToken } } });
        registerSocketRpcHandlers({ userId: custodian.id, socket: caller as unknown as Socket, io });
        const params = { v: 1, operationId: requestId, serverId: homeId, machineId: target.id, targetPath: input.targetPath };
        const callId = randomUUID();
        const execution = ExternalActionMachineRpcExecutionV1Schema.parse({ v: 1, authorization: root,
            effectActionId: root.binding.actionId, target: root.binding.target, installationId: source.installationId,
            machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: root.token,
                effectActionId: root.binding.actionId, target: root.binding.target, installationId: source.installationId!,
                event: SOCKET_RPC_EVENTS.CALL, method, requestId: callId, params,
                workspaceSyncSourceWriterTargetRouting: routing, privateKey: sourceKeys.secretKey }) });
        const callback = vi.fn();
        await triggerSocketHandler(caller, SOCKET_RPC_EVENTS.CALL, { method, params, requestId: callId,
            externalActionExecution: execution, workspaceSyncSourceWriterTargetRouting: routing }, callback);
        expect(callback).toHaveBeenCalledWith({ ok: true, result: { v: 1, kind: 'empty' } });
        expect(forwarded).toHaveLength(1);
        expect(forwarded[0]?.callerInputAuthorization?.binding).toEqual(root.binding);
        expect(forwarded[0]?.callerInputAuthorization?.token === root.token).toBe(true);
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: target.id,
            principal: { kind: 'account', accountId: actor.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        const useTarget = await verify();
        expect(useTarget.statusCode, useTarget.body).toBe(403);
        expect(useTarget.json()).toMatchObject({ error: 'access_denied' });
        await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: target.id,
            principal: { kind: 'account', accountId: actor.id } }));
        expect((await verify()).statusCode).toBe(403);
    });

    it.each(['use', 'removed'] as const)('dispatches grantee Manage→%s through existing access-loss custody', async remaining => {
        const owner = await db.account.create({ data: {} });
        const member = await db.account.create({ data: {} });
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            active: true, metadata: 'encrypted-metadata', installationId } });
        const grant = { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: 'account' as const, accountId: member.id } };
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { ...grant, level: 'admin' }))).toMatchObject({ kind: 'saved' });
        const calls: unknown[] = [];
        const method = `${machine.id}:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`;
        const target = { id: 'downgrade-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId },
            timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => {
                const params = MachineAccessLossCustodyRequestV1Schema.parse(request.params);
                if ('kind' in params) return { kind: 'requesters', accountIds: [member.id, owner.id], coverage: 'complete' };
                calls.push(params);
                return { kind: 'settled' };
            } }) };
        const io = createSocketRoomDiscoveryHarness(async room =>
            room === target.id || room === `rpc:${owner.id}:${method}` ? [target] : []);
        eventRouter.setIo(io, { forwardRpc: request => forwardRpcCall({ io, ...request }) });
        try {
            if (remaining === 'use') {
                expect(await inTx(tx => setMachineAccessGrantInTx(tx, { ...grant, level: 'view' }))).toMatchObject({ kind: 'saved' });
            } else {
                expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: 'removed' });
            }
            await vi.waitFor(() => expect(calls).toEqual([{ v: 1, subjectAccountId: member.id,
                ...(remaining === 'use' ? { remainingRole: 'use' } : {}) }]));
            const firstCleanup = calls[0];
            await recoverMachineAccessLossCustody({ machineId: machine.id,
                expectedCustodianAccountId: owner.id, expectedInstallationId: installationId });
            // Reconnect uses that same current-role projection, not an old full-loss
            // assumption. The custodian census subject gets no cleanup at all.
            expect(calls).toEqual([firstCleanup, firstCleanup]);
        } finally { eventRouter.clearIo(); }
    });

    it.each([
        ['admission', 'admission_refused:machine_unavailable'],
        ['installation', 'installation_mismatch'],
        ['target-installation', 'installation_mismatch'],
        ['missing-target', 'target_not_found'],
        ['missing-forwarder', 'forwarder_unavailable'],
        ['disconnected-target', `forward_failed:${RPC_ERROR_CODES.OUTCOME_UNKNOWN}`],
        ['uncoded-transport', 'forward_failed:unknown'],
        ['failed-discovery', `forward_failed:${RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE}`],
        ['invalid-response', 'response_invalid'],
        ['daemon-refusal', `forward_failed:${RPC_ERROR_CODES.FORBIDDEN}`],
        ['incomplete-response', 'cleanup_incomplete'],
    ] as const)('retains the content-free custody reason for %s', async (scenario, reason) => {
        const owner = await db.account.create({ data: {} });
        const requester = await db.account.create({ data: {} });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            active: scenario !== 'admission', metadata: 'encrypted-metadata', installationId: randomUUID() } });
        const input = { machineId: machine.id, subjectAccountId: requester.id, expectedCustodianAccountId: owner.id,
            expectedInstallationId: scenario === 'installation' ? randomUUID() : machine.installationId! };
        const method = `${machine.id}:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`;
        const target = { id: 'diagnostic-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: scenario === 'target-installation' ? randomUUID() : machine.installationId },
            timeout: () => ({ emitWithAck: async () => {
                if (scenario === 'disconnected-target') throw Object.assign(new Error('private transport detail'), { code: 'SOCKET_DISCONNECTED' });
                if (scenario === 'uncoded-transport') throw new Error('private transport detail');
                if (scenario === 'invalid-response') return { kind: 'settled', privateData: 'must not escape' };
                if (scenario === 'daemon-refusal') return { error: 'private refusal detail', errorCode: RPC_ERROR_CODES.FORBIDDEN };
                return { kind: scenario === 'incomplete-response' ? 'incomplete' : 'settled' };
            } }) };
        const io = createSocketRoomDiscoveryHarness(async room => {
            if (scenario === 'failed-discovery') throw new Error('private discovery detail');
            return scenario !== 'missing-target' && (room === target.id || room === `rpc:${owner.id}:${method}`) ? [target] : [];
        });
        eventRouter.setIo(io, scenario === 'missing-forwarder' ? {} : { forwardRpc: request => forwardRpcCall({ io, ...request }) });
        try {
            expect(await dispatchMachineAccessLossCustody(input)).toEqual({ kind: 'incomplete', reason });
        } finally { eventRouter.clearIo(); }
    });

    it('finishes an admitted custody dispatch without repeating its Home admission snapshot', async () => {
        const owner = await db.account.create({ data: {} });
        const requester = await db.account.create({ data: {} });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            active: true, metadata: 'encrypted-metadata', installationId: randomUUID() } });
        const method = `${machine.id}:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`;
        const target = { id: 'admitted-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId },
            timeout: () => ({ emitWithAck: async () => ({ kind: 'settled' }) }) };
        const io = createSocketRoomDiscoveryHarness(async room => {
            if (room === target.id) await db.machine.update({ where: { id: machine.id }, data: { active: false } });
            return room === target.id || room === `rpc:${owner.id}:${method}` ? [target] : [];
        });
        eventRouter.setIo(io, { forwardRpc: request => forwardRpcCall({ io, ...request }) });
        try {
            expect(await dispatchMachineAccessLossCustody({ machineId: machine.id, subjectAccountId: requester.id,
                expectedCustodianAccountId: owner.id, expectedInstallationId: machine.installationId! })).toEqual({ kind: 'settled' });
        } finally { eventRouter.clearIo(); }
    });

    it('identifies every access-loss forward, live and on reconnect, with its own transport request id', async () => {
        const owner = await db.account.create({ data: {} });
        const requester = await db.account.create({ data: {} });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            active: true, metadata: 'encrypted-metadata', installationId: randomUUID() } });
        const method = `${machine.id}:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`;
        const requestIds: unknown[] = [];
        const target = { id: 'identified-daemon', data: { clientType: 'machine-scoped', userId: owner.id,
            machineId: machine.id, verifiedMachineInstallationId: machine.installationId },
            timeout: () => ({ emitWithAck: async (_event: string, payload: { requestId?: unknown; params?: { kind?: unknown } }) => {
                requestIds.push(payload.requestId);
                // The daemon's reconnect census names the withdrawn person; each dispatch settles.
                return payload.params?.kind === 'requesters'
                    ? { kind: 'requesters', accountIds: [requester.id], coverage: 'complete' } : { kind: 'settled' };
            } }) };
        const io = createSocketRoomDiscoveryHarness(async room => room === target.id || room === `rpc:${owner.id}:${method}` ? [target] : []);
        eventRouter.setIo(io, { forwardRpc: request => forwardRpcCall({ io, ...request }) });
        try {
            const custody = { machineId: machine.id, expectedCustodianAccountId: owner.id, expectedInstallationId: machine.installationId! };
            expect(await dispatchMachineAccessLossCustody({ ...custody, subjectAccountId: requester.id })).toEqual({ kind: 'settled' });
            const { result: _result, ...transactions } = await captureSqliteTransactionModes('AccessKey', () => recoverMachineAccessLossCustody(custody));
            console.info('machine-custody-reconnect-read-modes', transactions);
            expect(transactions).toEqual({ readSnapshots: 1, writeTransactions: 0 });
        } finally { eventRouter.clearIo(); }
        // Live dispatch, reconnect census, reconnect re-dispatch: each its own id, none persisted or reused.
        expect(requestIds).toHaveLength(3);
        for (const id of requestIds) expect(id).toMatch(/^rpc_[0-9a-f-]{36}$/u);
        expect(new Set(requestIds).size).toBe(3);
    });

    it('preserves the owner and entitled recipient runners and ends the withdrawn requester runner at its turn boundary', async () => {
        const accounts = await Promise.all(Array.from({ length: 3 }, () => db.account.create({ data: { encryptionMode: 'plain' } })));
        const [owner, requester, survivor] = accounts;
        let machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner!.id,
            active: true, metadata: encodePlainMachineStoredContent({ host: 'admitted-runners', platform: process.platform,
                happyCliVersion: 'test', homeDir: '/fixture', happyHomeDir: '/fixture/.happier' }), installationId: randomUUID(),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        for (const account of [requester!, survivor!]) expect(await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: owner!.id, machineId: machine.id, principal: { kind: 'account', accountId: account.id }, level: 'view',
        }))).toMatchObject({ kind: 'saved' });
        expect(await db.accessKey.count({ where: { machineId: machine.id } })).toBe(0);
        const serverId = 'home';
        const directory = join(harness.baseDir, `admitted-runners-${machine.id}`);
        const credentials = { token: await createAccountTokenForTests(owner!.id,
            { kind: 'terminal', authority: 'account_automation' }), encryption: null };
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerAccountProfileRoute(app);
        registerAccountEncryptionRoutes(app);
        await app.ready();
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: 'https://admitted-runners.test' });
        const currentnessSocket = await createRequesterCurrentnessSocketHarness();
        const tracked: TrackedSessionMap = new Map();
        let sessionActivityOwner: LiveWorkProducerV1 | null = null;
        const sessionActivity = createLiveWorkProducerGroup(() => sessionActivityOwner ? [sessionActivityOwner] : null);
        const inventory = createManagedActivityInventory({ producers: [sessionActivity] });
        let apiMachine!: ApiMachineClient;
        const host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: directory,
            activeServerDir: join(directory, 'servers', serverId), serverId,
            serverHttpBaseUrl: 'https://admitted-runners.test', machineId: machine.id,
            custodianAccountId: owner!.id, credentials,
            connectedServicesMaterializationBaseDir: join(directory, 'connected-services'),
            registry: new ConnectedServiceRuntimeRegistry(), trackedSessions: tracked,
            getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
            getApiMachineForSessions: () => apiMachine,
            beforeStartup: async () => {
                await writeStoredCredentialsForServerId(serverId, credentials);
                const installation = await readOrCreateInstallationIdentity();
                machine = await db.machine.update({ where: { id: machine.id }, data: {
                    installationId: installation.installationId,
                    installationMlDsa65PublicKey: deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installation.privateKey, 'base64url')), installationXWingPublicKey: installationXWingPublicKeyFixture(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installation.privateKey, 'base64url'))),
                } });
                apiMachine = new ApiMachineClient(credentials.token, { id: machine.id,
                    installationId: installation.installationId, encryptionMode: 'plain',
                    metadata: { host: 'admitted-runners', platform: process.platform, happyCliVersion: 'test',
                        homeDir: directory, happyHomeDir: directory }, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 });
            },
            startup: { readLiveWorkInventory: inventory.read, pluginRuntimeController: pluginReloadController,
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: machine.id, serverIdentityId: serverId }) },
        });
        sessionActivityOwner = host.runtime.sessionLiveWorkProducer;
        sessionActivity.notifyChanged();
        onTestFinished(async () => {
            inventory.dispose(); sessionActivity.dispose();
            await host.dispose(); await apiMachine.shutdown();
            await currentnessSocket.close(); restoreHttp(); await app.close();
        });
        const children = accounts.map(() => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']));
        try {
            await Promise.all(children.map(child => once(child, 'spawn')));
            for (const [index, child] of children.entries()) {
                if (!child.pid) throw new Error('Missing child PID');
                const identity = await readProcessIdentityByPid(child.pid);
                if (!identity?.processStartTimeMs) throw new Error('Missing process identity');
                const trackingKey = mintSessionTrackingKey();
                tracked.set(trackingKey, { trackingKey, pid: child.pid, childProcess: child, startedBy: 'daemon',
                    happySessionId: randomUUID(), processStartTimeMs: identity.processStartTimeMs,
                    requesterWorkAttributionV1: { serverId, accountId: accounts[index]!.id,
                        machineId: machine.id, installationId: machine.installationId! } });
            }
            // The actual Session producer feeds startup's inventory port. Runner
            // transport is deliberately unavailable; census must retain its ownership.
            const beforeWithdrawal = await inventory.read();
            for (const session of tracked.values()) expect(beforeWithdrawal.items).toContainEqual(expect.objectContaining({ ownerRef: session,
                attribution: session.requesterWorkAttributionV1 }));
            const rpc = apiMachine.getMachineRoleRpcHandlerManager();
            let settle!: (result: unknown) => void;
            const settled = new Promise<unknown>(resolve => { settle = resolve; });
            const method = `${machine.id}:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`;
            const target = { id: 'installed-daemon', data: { clientType: 'machine-scoped', userId: owner!.id,
                machineId: machine.id, verifiedMachineInstallationId: machine.installationId,
                accountStoredContentCompatibility: evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilitySocketAuthV1({
                    accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
                })) }, timeout: () => ({
                    emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => {
                        // This boundary is the authenticated Home socket, whose
                        // ApiMachine listener supplies this exact provenance.
                        const result = await rpc.handleRequest(request, undefined, 'authenticated_home_socket');
                        settle(result);
                        return result;
                    },
                }) };
            const io = createSocketRoomDiscoveryHarness(async room =>
                room === target.id || room === `rpc:${owner!.id}:${method}` ? [target] : []);
            eventRouter.setIo(io, { forwardRpc: request => forwardRpcCall({ io, ...request }) });
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: owner!.id,
                machineId: machine.id, principal: { kind: 'account', accountId: requester!.id } }))).toMatchObject({ kind: 'removed' });
            // The withdrawn requester's turn is running: its Session ends only at its boundary
            // (owner ruling 2026-11-20), which its own settled live-work push reports.
            const requesterSession = [...tracked.values()].find(session => session.pid === children[1]!.pid)!;
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(children[1]!.exitCode).toBeNull();
            host.runtime.sessionLiveWorkProducer.notifySessionChanged(requesterSession.happySessionId!, { runnerPid: requesterSession.pid,
                revision: 1, activity: { session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', settledAt: 1 } });
            // The forward answers once the Stop at the boundary ran. Its kind is not asserted: this plain
            // child is no runner, and proving its exit needs the Machine socket this fixture leaves unconnected.
            await settled;
            await expect.poll(() => children[1]!.exitCode !== null || children[1]!.signalCode !== null).toBe(true);
            for (const index of [0, 2]) {
                expect(children[index]!.exitCode).toBeNull();
                expect(children[index]!.signalCode).toBeNull();
                expect([...tracked.values()].some(session => session.pid === children[index]!.pid!)).toBe(true);
            }
        } finally {
            eventRouter.clearIo();
            for (const child of children) if (child.exitCode === null && child.signalCode === null) {
                child.kill();
                await once(child, 'exit');
            }
        }
    });
});
