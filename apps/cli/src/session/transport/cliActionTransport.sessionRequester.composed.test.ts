import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture,
  createEncryptedSessionContentFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const sessionId = 'c123456789012345678901234';
const machineId = 'machine';
const installed = { token: 'installed-token', encryption: null } as const;

/** The reviewed root Home mints for a Session Agent's Action on the owner's Machine. */
function sessionAgentContext(actorAccountId: string, encryptionMode: 'plain' | 'e2ee' = 'plain'): RpcActionExecutorContext {
  const target = { kind: 'session' as const, sessionId };
  const caller = { kind: 'session' as const, sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 };
  return {
    surface: 'mcp', authority: 'account_automation', bypassApprovals: true, approvalProfileId: null, serverId: 'home', actionRequestId: 'open',
    actionCaller: caller,
    agentStartContext: { caller, baseline: { machineId, directory: '/agent/project' },
      ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' },
    machineAdmission: { actorAccountId, custodianAccountId: 'owner', machineId, installationId: 'installation',
      role: actorAccountId === 'owner' ? 'manage' : 'use', encryptionMode },
    externalActionTarget: target,
    expectedSessionAddress: { serverId: 'home', sessionId },
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'session-root', binding: {
      accountId: actorAccountId, custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 0 },
      accountEncryptionMode: encryptionMode, serverIdentityId: 'home', actionId: 'session.open', requestId: 'open', machineId,
      installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
      sessionActionSource: { machineId, installationId: 'installation' },
      sessionActionOrigin: { v: 1, caller, requestId: 'open', sourceTurnId: 'turn', callerPermissionMode: 'default' },
    } }),
  };
}

function createDeps(directTarget?: Parameters<typeof createCliActionDeps>[0]['machineActionDirectTargetTransport']) {
  return createCliActionDeps({
    token: installed.token, credentials: installed, sessionId: 'agent-session', mode: 'plain', ctx: null,
    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
    externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
    ...(directTarget ? { machineActionDirectTargetTransport: directTarget } : {}),
  });
}

function sessionRow(active: boolean) {
  const tuple = buildSessionMetadataEnvelopeFields({ credentials: installed, accountEncryptionMode: 'plain', storedContentMode: 'plain',
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    metadata: { machineId, path: '/repo' }, agentState: null });
  return createSessionRecordFixture({ id: sessionId, active, machineId, encryptionMode: 'plain',
    metadataLayoutVersion: 1, metadata: tuple.sharedMetadata.ciphertext, ownerMetadata: tuple.ownerMetadata,
    metadataVersion: 1, agentState: tuple.agentState, agentStateVersion: 1, share: null });
}

const sessionReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).includes('/v2/sessions/'));

describe('shared Session action transport for a Session Agent requester', () => {
  beforeEach(() => {
    const row = sessionRow(true);
    // Home HTTP is the boundary; transport resolution and the consumer stay real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected HTTP read: ${url}`);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('opens the Session as a distinct Agent requester\'s own admitted Account', async () => {
    const context = sessionAgentContext('requester');
    const authorization = await projectRequesterAccountActionAuthorization({
      authorization: context.externalActionExecutionAuthorization!,
      serverIdentityId: 'home',
      bootstrap: {
        credentials: { token: 'requester-token', encryption: null },
        attribution: { accountId: 'requester', serverId: 'home', machineId, installationId: 'installation' },
        serverHttpBaseUrl: 'https://home.example.test', isCurrent: async () => true, getBoundSessionId: () => 'agent-session',
      },
    });
    if (!authorization) throw new Error('Requester fixture did not admit its own custody');

    const result = await createDeps().sessionOpen({ sessionId, serverId: 'home' },
      { ...context, externalActionExecutionAuthorization: authorization });

    expect(result).toMatchObject({ ok: true, status: 'opened', sessionId });
    expect(sessionReads().length).toBeGreaterThan(0);
    expect(sessionReads().map(([, config]) => JSON.stringify(config?.headers ?? {})).join('\n')).not.toContain(installed.token);
  });

  it.each([
    { target: 'parked managed guest', nativeReady: false },
    { target: 'ready installed computer', nativeReady: true },
  ])('opens an inactive Session on the $target under the Agent requester’s own sign-in', async ({ nativeReady }) => {
    const context = sessionAgentContext('requester', 'e2ee');
    const home = 'https://home.example.test';
    const claims = Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url');
    const token = `header.${claims}.signature`;
    const machineKey = new Uint8Array(32).fill(11);
    const contentRoot = new Uint8Array(32).fill(22);
    const credentials = { token, credentialProvenance: 'stored_session' as const,
      encryption: { type: 'dataKey' as const, machineKey, contentRoot,
        publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey } };
    const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
    const row = createSessionRecordFixture({ id: sessionId, active: false,
      ...createEncryptedSessionContentFixture({ sessionId, machineKey, contentRoot, keyMadeByAccount: true,
        metadata: { machineId, path: '/requester/project',
          ...(nativeReady ? { claudeSessionId: 'native-session',
            runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } } : {}) },
      }),
    });
    const get = vi.mocked(axios.get);
    const read = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => {
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) {
        return { status: 200, data: { session: row } };
      }
      if (String(url).endsWith(`/v1/machines/${machineId}`)) {
        if (url !== `${home}/v1/machines/${machineId}` || config?.headers?.Authorization !== `Bearer ${token}`) {
          return { status: 404, data: { error: 'machine_not_found' } };
        }
        return { status: 200, data: { machine: {
          id: machineId, kind: 'persistent', installationId: 'installation', installationPublicKey: Buffer.alloc(32, 1).toString('base64'),
          managedMachineRef: { homeId: 'home', managedId: 'guest' },
          managedInputRuntime: { nativeReady: false, wakeState: null, asleepWake: 'off' },
          active: true, activeAt: Date.now(), createdAt: 1, updatedAt: 1, seq: 1,
          metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, revokedAt: null, replacedByMachineId: null,
          storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
        } } };
      }
      if (url === `${home}/v1/account/encryption/currentness`) {
        return readCurrentness();
      }
      return read(url, config);
    });
    const authorization = await projectRequesterAccountActionAuthorization({
      authorization: context.externalActionExecutionAuthorization!,
      serverIdentityId: 'home',
      bootstrap: {
        credentials,
        attribution: { accountId: 'requester', serverId: 'home', machineId, installationId: 'installation' },
        serverHttpBaseUrl: home, isCurrent: async () => true, getBoundSessionId: () => 'agent-session',
      },
    });
    if (!authorization) throw new Error('Requester fixture did not admit its own custody');

    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (url !== `${home}/v2/sessions/${sessionId}/pending` || config?.headers?.Authorization !== `Bearer ${token}`) {
        throw new Error(`Unexpected HTTP write: ${url}`);
      }
      return { status: 200, data: { didWrite: true, message: { localId: body.localId } } };
    });

    const invoke = vi.fn(async (_method: string, _request: unknown) => ({ type: 'success', sessionId }));
    const result = await createDeps(nativeReady ? { machineId, invoke } : undefined).sessionOpen(
      { sessionId, serverId: 'home' }, { ...context, externalActionExecutionAuthorization: authorization },
    );

    const calls = get.mock.calls.map(([url, config]) => ({ url, requester: config?.headers?.Authorization === `Bearer ${token}` }));
    expect(result, JSON.stringify(calls)).toEqual({ ok: true, status: 'opened', sessionId, serverId: 'home',
      address: { serverId: 'home', sessionId } });
    if (nativeReady) {
      expect(invoke.mock.calls.map(([, request]) => request)).toMatchObject([
        { type: 'resume-session', sessionId, directory: '/requester/project' },
      ]);
      expect(post).not.toHaveBeenCalled();
      return;
    }
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.calls[0]?.[1]).toMatchObject({ localId: 'open', resumeWhenAvailable: true, automatedInput: true });
    const machineReads = get.mock.calls.filter(([url]) => String(url).endsWith(`/v1/machines/${machineId}`));
    expect(machineReads.some(([, config]) => config?.headers?.Authorization === `Bearer ${token}`)).toBe(true);
    expect(machineReads.some(([, config]) => config?.headers?.Authorization === `Bearer ${installed.token}`)).toBe(false);
  });

  it('refuses another person without their own Account custody, naming that cause, instead of using the installed Account', async () => {
    const result = await createDeps().sessionOpen({ sessionId, serverId: 'home' }, sessionAgentContext('grantee'));

    expect(result).toMatchObject({ ok: false, errorCode: 'requester_session_custody_unavailable' });
    expect(sessionReads()).toEqual([]);
  });

  it.each([
    { name: 'the Team sign-in Home requires', status: 403, body: { error: 'team_authentication_required' }, errorCode: 'team_authentication_required' },
    { name: 'a sign-in Home does not accept', status: 401, body: { error: 'invalid_token' }, errorCode: 'not_authenticated' },
    { name: 'any other refusal of the sign-in', status: 403, body: { error: 'forbidden' }, errorCode: 'not_authenticated' },
  ])('names $name when Home refuses the Session read', async ({ status, body, errorCode }) => {
    const answer = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => String(url).includes(`/v2/sessions/${sessionId}`)
      ? { status, data: body } : await answer(url, config));

    const result = await createDeps().sessionOpen({ sessionId, serverId: 'home' }, { surface: 'mcp', authority: 'account_automation' });

    expect(result).toMatchObject({ ok: false, errorCode });
  });
});
