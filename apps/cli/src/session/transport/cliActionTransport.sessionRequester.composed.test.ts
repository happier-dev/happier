import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const sessionId = 'c123456789012345678901234';
const machineId = 'machine';
const installed = { token: 'installed-token', encryption: null } as const;

/** The reviewed root Home mints for a Session Agent's Action on the owner's Machine. */
function sessionAgentContext(actorAccountId: string): RpcActionExecutorContext {
  const target = { kind: 'session' as const, sessionId };
  return {
    surface: 'mcp', authority: 'account_automation', bypassApprovals: true, approvalProfileId: null, serverId: 'home', actionRequestId: 'open',
    actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
    machineAdmission: { actorAccountId, custodianAccountId: 'owner', machineId, installationId: 'installation',
      role: actorAccountId === 'owner' ? 'manage' : 'use', encryptionMode: 'plain' },
    externalActionTarget: target,
    expectedSessionAddress: { serverId: 'home', sessionId },
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'session-root', binding: {
      accountId: actorAccountId, custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 0 },
      accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId: 'session.open', requestId: 'open', machineId,
      installationId: 'installation', target, requestEnvelopeDigest: 'a'.repeat(43),
    } }),
  };
}

function createDeps() {
  return createCliActionDeps({
    token: installed.token, credentials: installed, sessionId: 'agent-session', mode: 'plain', ctx: null,
    serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.example.test',
    externalActionMachineInstallationId: 'installation', externalActionMachineRequestPrivateKey: new Uint8Array(64),
  });
}

const sessionReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).includes('/v2/sessions/'));

describe('shared Session action transport for a Session Agent requester', () => {
  beforeEach(() => {
    const tuple = buildSessionMetadataEnvelopeFields({ credentials: installed, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      metadata: { machineId, path: '/repo' }, agentState: null });
    const row = createSessionRecordFixture({ id: sessionId, active: true, machineId, encryptionMode: 'plain',
      metadataLayoutVersion: 1, metadata: tuple.sharedMetadata.ciphertext, ownerMetadata: tuple.ownerMetadata,
      metadataVersion: 1, agentState: tuple.agentState, agentStateVersion: 1, share: null });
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
        serverHttpBaseUrl: 'https://home.example.test', isCurrent: async () => true,
      },
    });
    if (!authorization) throw new Error('Requester fixture did not admit its own custody');

    const result = await createDeps().sessionOpen({ sessionId, serverId: 'home' },
      { ...context, externalActionExecutionAuthorization: authorization });

    expect(result).toMatchObject({ ok: true, status: 'opened', sessionId });
    expect(sessionReads().length).toBeGreaterThan(0);
    expect(sessionReads().map(([, config]) => JSON.stringify(config?.headers ?? {})).join('\n')).not.toContain(installed.token);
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
