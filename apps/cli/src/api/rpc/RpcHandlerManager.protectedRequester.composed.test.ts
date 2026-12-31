import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { registerSessionRollbackRpcHandler } from '@/agent/runtime/session/loop/sessionRollbackRpc';
import { reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createCliSessionActionTransport } from '@/session/transport/cliActionTransport';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createSessionRpcAuthorization } from '../session/client/sessionRpcAuthorization';
import { RpcHandlerManager } from './RpcHandlerManager';

const callSessionRpc = vi.hoisted(() => vi.fn());
// The relay between the replaying daemon and the Session's runner; both ends stay real.
vi.mock('@/session/transport/rpc/sessionRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>(), callSessionRpc,
}));

const homeServerIdentityId = 'srv_home';
const machineId = 'machine';
const sessionId = 'session-1';
const target = { type: 'before_user_message', userMessageSeq: 7 } as const;
const method = `${sessionId}:${SESSION_RPC_METHODS.SESSION_ROLLBACK}`;

// A protected runner holds its Session's admitted requester, never the key to that person's Settings.
describe('a signed Session Action in a protected runner', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'happier-protected-requester-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
  });
  afterEach(async () => {
    callSessionRpc.mockReset();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(directory, { recursive: true, force: true });
  });

  async function rewind(accountId: string, tamper = false, protectedAccountId = 'owner') {
    const installation = await readOrCreateInstallationIdentity();
    const rewound: unknown[] = [];
    const prepareRequesterAccountContext = vi.fn(async () => null);
    const runner = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId,
      encryptionMode: 'plain', logger: () => {},
      protectedSessionRequester: { accountId: protectedAccountId, homeServerIdentityId },
      authorizeRequest: createSessionRpcAuthorization({ sessionId, localMachineId: machineId, serverUrl: 'https://home.test',
        isClosed: () => false, readHomeServerIdentityId: () => homeServerIdentityId }),
      // What the installed opener settles to in this runner: no content root, so no Settings.
      prepareRequesterAccountContext });
    registerSessionRollbackRpcHandler(runner, () => ({ rollbackConversation: async request => {
      rewound.push(request.target);
      return { ok: true, target: request.target };
    } }));
    const params = { v: 1, target };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'rewind-root', binding: {
      accountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      accountEncryptionMode: 'e2ee', serverIdentityId: homeServerIdentityId, actionId: SESSION_ROLLBACK_ACTION_ID_V1,
      requestId: 'rewind-request', machineId, installationId: installation.installationId,
      target: { kind: 'session', sessionId }, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const callerInputAuthorization = sealExternalActionRequesterAccountContextV1({ authorization: root,
      // A request carries the person's sign-in, never a key of their Account.
      credentials: { token: `${accountId}-token` },
      // On their own computer they also prove their Account key, which stays with the sender.
      ...(accountId === 'owner' ? { accountProofKeys: { contentKey: new Uint8Array(32).fill(8) } } : {}),
      purpose: { kind: 'machine_rpc', method: SESSION_RPC_METHODS.SESSION_ROLLBACK,
        params: tamper ? { ...params, target: { ...target, userMessageSeq: 1 } } : params },
      ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
    callSessionRpc.mockImplementation(async ({ method: called, request }: { method: string; request: unknown }) => (
      await runner.handleRequest({ method: called, params: request, requestId: 'rpc_11111111-1111-4111-8111-111111111111',
        callerAuthority: 'present_user', callerInputAuthorization,
        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'owner', machineId,
          installationId: installation.installationId, role: accountId === 'owner' ? 'manage' : 'use', encryptionMode: 'e2ee' },
      }, undefined, 'authenticated_home_socket')));
    const credentials = { token: 'daemon-token', encryption: null };
    const { callSessionRpcForTransport } = createCliSessionActionTransport({ token: credentials.token, credentials,
      sessionId: 'another', mode: 'plain', ctx: null }, {
      callMachineAction: async () => { throw new Error('No Machine Action expected'); },
      normalizeStringValue: value => typeof value === 'string' ? value : null,
      readCurrentSessionMetadata: async () => null,
      readServerFeaturesSnapshot: async () => undefined,
      resolveCurrentSessionValue: async () => null, resolveServerRequestHeaders: () => null,
      withProjectHome: run => run(),
    });
    const transport = { ok: true as const, sessionId, mode: 'plain' as const, ctx: null,
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
      rawSession: createSessionRecordFixture({ id: sessionId, active: true, machineId }) };
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      // The person's own Account waiver; approval routing is not what this case proves.
      readActionsSettings: context => normalizeActionsSettingsV1({ v: 1,
        approvalWaivedSurfaces: { 'session.rollback': [context.surface] } }),
      sessionRollback: async ({ signal }) => await callSessionRpcForTransport(transport,
        SESSION_RPC_METHODS.SESSION_ROLLBACK, params, signal) });
    const result = await executor.execute(SESSION_ROLLBACK_ACTION_ID_V1, { target },
      { surface: 'cli', defaultSessionId: sessionId });
    return { result, rewound, prepareRequesterAccountContext };
  }

  it.each(['owner', 'guest'])('rewinds for the admitted %s without opening their Settings', async accountId => {
    const { result, rewound, prepareRequesterAccountContext } = await rewind(accountId, false, accountId);
    expect(result).toEqual({ ok: true, result: { ok: true, target } });
    expect(rewound).toEqual([target]);
    expect(prepareRequesterAccountContext).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'another person', accountId: 'guest', tamper: false, protectedAccountId: 'owner' },
    { name: 'a request that was not the signed one', accountId: 'owner', tamper: true, protectedAccountId: 'owner' },
    { name: 'the owner on a guest-admitted Session', accountId: 'owner', tamper: false, protectedAccountId: 'guest' },
  ])('returns the runner\'s own refusal to the caller for $name', async ({ accountId, tamper, protectedAccountId }) => {
    const { result, rewound } = await rewind(accountId, tamper, protectedAccountId);
    expect(result).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN', effectAttempted: false,
      failureCause: { phase: 'rpc.admission.requester_account_preparation' } });
    expect(rewound).toEqual([]);
  });
});
