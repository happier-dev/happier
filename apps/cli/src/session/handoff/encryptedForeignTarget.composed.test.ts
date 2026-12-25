import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { createPqAccountForeignMachineFailure, isRequesterCustodyMachineRpcMethodV1 } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encrypt } from '@/api/encryption';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineSessionHandoffRpcHandlers } from '@/api/machine/sessionHandoff/handlers';
import { createTrackedSessionHandoffCoordinator } from '@/daemon/actionOperations/createTrackedSessionHandoffCoordinator';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createWorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';

const { machineTransport } = vi.hoisted(() => ({ machineTransport: vi.fn() }));
// The Machine socket is the network boundary between the Workflow's, the source and the target computer.
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(), callMachineRpc: machineTransport }));

afterEach(() => { vi.restoreAllMocks(); machineTransport.mockReset(); });

it('keeps an encrypted Session running when a Workflow moves it to another person’s computer', async () => {
  await withTempDir('handoff-encrypted-foreign-', async activeServerDir => {
    const sessionId = `c${'e'.repeat(24)}`;
    const accountId = 'requester';
    const contentRoot = new Uint8Array(32).fill(37);
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: { type: 'rotatedContent' as const, contentRoot, recoveryLocator: new Uint8Array(32).fill(42) } };
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', accountScopedWriteV2At: 1,
      rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot)) });
    const sessionKey = await createResourceDataKey({ credentials, suite: 'self', purpose: 'session', mode: 'e2ee' });
    if (sessionKey.mode !== 'e2ee') throw new Error('Expected an encrypted Session fixture');
    const target = { id: 'target', active: true, kind: 'persistent' as const, revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
      installationId: 'target-installation', accessClass: 'full',
      access: { custodian: { accountId: 'other-person', displayName: 'Other' }, role: 'manage' as const, resourceMode: 'e2ee' as const,
        accessState: 'ready' as const, sessionStart: 'scoped' as const } };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      switch (new URL(String(url)).pathname) {
        case '/v1/account/encryption/currentness': return { status: 200, data: currentness };
        case '/v1/account/encryption': return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        case `/v2/sessions/${sessionId}`: return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId,
          encryptionMode: 'e2ee', share: null, dataEncryptionKey: sessionKey.dataEncryptionKey,
          metadata: Buffer.from(encrypt(sessionKey.dataKey, 'dataKey', { machineId: 'source', path: '/source' })).toString('base64') }) } };
        case '/v1/machines/target': return { status: 200, data: { machine: target } };
        default: throw new Error(`Unexpected Home read ${url}`);
      }
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => await axios.get(String(config.url), config));

    const events: string[] = [];
    const source = new RpcHandlerManager({ scopePrefix: 'source', localMachineId: 'source', encryptionMode: 'plain',
      authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
    machineTransport.mockImplementation(async ({ machineId, method, request, requestId }: Readonly<{
      machineId: string; method: string; request: unknown; requestId?: string }>) => {
      if (machineId === 'source') {
        return await source.invokeLocal(method, request, { localActionContext: { actionRequestId: requestId } });
      }
      // The Home answers for a computer of another person before the request reaches it.
      if (isRequesterCustodyMachineRpcMethodV1(method)) {
        const refusal = createPqAccountForeignMachineFailure();
        throw createRpcCallError({ error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false, failureCause: refusal.failureCause });
      }
      events.push(`${machineId}:${method}`);
      if (method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET) {
        return { protocolVersion: 3, atomicTargetResume: false, targetCleanup: false };
      }
      throw new Error(`Unexpected Machine method ${method}`);
    });
    registerMachineSessionHandoffRpcHandlers({
      rpcHandlerManager: source, localMachineId: 'source', runtimeConfig: { activeServerDir },
      coordinateSessionHandoff: createTrackedSessionHandoffCoordinator({ expectedAccountServerId: 'home', readCredentials: async () => credentials,
        workspaceSyncAdapter: createWorkspaceSyncHandoffAdapter({ sync: {} as never,
          bootstrap: async () => { throw new Error('Unexpected workspace bootstrap'); } }) }),
      loadSessionMetadata: async () => ({ machineId: 'source', path: '/source' }),
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { sessions: { enabled: true, handoff: { enabled: true } }, machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: true } } } },
        capabilities: {},
      }) }),
      stopSessionForHandoff: async () => { events.push('source:stopped'); return 'stopped'; },
      exportSessionBundle: async () => ({ targetPath: '/target',
        agentBundle: { agentId: 'claude', remoteSessionId: 'native-session', transcriptBase64: 'e30K' } }),
    });
    const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
      serverHttpBaseUrl: 'https://home.test',
      machineActionDirectTargetTransport: { machineId: 'workflow-computer', invoke: async () => { throw new Error('Unexpected local call'); } } }));

    const result = await executor.execute('session.handoff',
      { sessionId, targetMachineId: 'target', targetPath: '/target', workspaceAction: { kind: 'none' } },
      { surface: 'agent', authority: 'account_automation', actionRequestId: 'workflow-handoff', bypassApprovals: true,
        actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } });

    expect({ result, events }).toMatchObject({ events: [],
      result: { ok: false, failureCause: { errorCode: 'pq_account_foreign_machine' } } });
  });
});
