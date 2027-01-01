import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { configuration } from '@/configuration';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { prepareRequesterAccountActionContext, readRequesterAccountActionContext, resetVerifiedRequesterAccountSettingsCacheForTests } from './requesterAccountActionProjection';
// Load the real lazy creation graph during collection, before the test budget.
import '@/session/services/createSpawnedSession';
import '@/session/replay/buildReplaySeededSpawnRecipe';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>>;
beforeEach(async () => { channel = await createRequesterCurrentnessSocketHarness(); });
afterEach(async () => { resetVerifiedRequesterAccountSettingsCacheForTests(); await channel.close();
  resetServerFeaturesClientForTests(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const HOME = 'https://continue-older-home.test';
const SOURCE = 'older-encrypted';
const installation = installationKeyPairFixture(new Uint8Array(32).fill(41));
const token = (session: string) => `e30.${Buffer.from(JSON.stringify({ sub: 'bob', session,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
const keptKeys = (fill: number) => {
  const machineKey = deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(fill));
  return { type: 'dataKey' as const, machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey };
};
const kept = (fill: number, session: string): StoredCredentials =>
  ({ token: token(session), encryption: keptKeys(fill), accountE2eeCustody: 'historical' });

/** A Session the Account wrote with its key 8, before it moved to Plain. */
function olderEncryptedSource() {
  const dataKey = new Uint8Array(32).fill(3);
  const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, dataKey), 'base64');
  return {
    session: createSessionRecordFixture({ id: SOURCE, seq: 1, encryptionMode: 'e2ee',
      metadata: seal({ flavor: 'codex', path: '/repo', machineId: 'machine' }),
      dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey,
        recipientPublicKey: keptKeys(8).publicKey, randomBytes: nacl.randomBytes }), 'base64') }),
    messages: [{ seq: 1, createdAt: 1, content: { t: 'encrypted' as const,
      c: seal({ role: 'user', content: { type: 'text', text: 'the older question' } }) } }],
  };
}

async function continueOlderSession(input: Readonly<{ sender: StoredCredentials; computer: StoredCredentials }>) {
  const source = olderEncryptedSource();
  const births: Record<string, unknown>[] = [];
  // Home is the system boundary; admission, keys, replay and creation stay real.
  vi.spyOn(axios, 'get').mockImplementation(async (raw: string) => {
    const { pathname } = new URL(raw);
    if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'bob' } };
    if (pathname === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 0 } };
    if (pathname === '/v1/account/encryption/currentness') {
      return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, updatedAt: 1 }) };
    }
    if (pathname === '/v1/machines/machine') return { status: 200, data: { machine: { id: 'machine', active: true, storageMode: 'plain',
      dataEncryptionKey: null, revokedAt: null, replacedByMachineId: null, operationProtocolCapabilitiesRevision: 1,
      access: { custodian: { accountId: 'bob', displayName: 'Bob' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1, 2, 3, 4] }, sessionSpawnPlacementOrigin: { protocolVersions: [1] } } } } };
    if (pathname === `/v2/sessions/${SOURCE}`) return { status: 200, data: { session: source.session } };
    if (pathname === `/v1/sessions/${SOURCE}/messages`) {
      return { status: 200, data: createReplayMessagesPage({ messages: source.messages, hasMore: false }) };
    }
    return { status: 404, data: {} };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (raw: string, body: unknown) => {
    const { pathname } = new URL(raw);
    if (pathname === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
    if (pathname === '/v1/sessions') births.push(body as Record<string, unknown>);
    return pathname === '/v1/sessions' ? { status: 503, data: {} } : { status: 200, data: { ok: true } };
  });
  vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({
    features: { sessions: { enabled: true }, encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } } },
    capabilities: { encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'e2ee' } } })));
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'continue-older-root', binding: {
    accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
    accountEncryptionMode: 'plain', serverIdentityId: 'srv_continue_older', machineId: 'machine', installationId: 'installation',
    actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: 'continue', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: 'machine' },
  } });
  const purpose = { kind: 'external_action' as const };
  const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
    credentials: await encodeRequesterCredentials({ token: input.sender.token, encryption: null }),
    accountProofKeys: resolveAccountProofKeys(input.sender, 'historical'),
    ...installationRecipientFixture(installation), randomBytes: nacl.randomBytes });
  const prepared = await prepareRequesterAccountActionContext({ authorization, purpose, machineId: 'machine', installationId: 'installation',
    installationPrivateKey: installation.secretKey, serverId: configuration.activeServerId, serverIdentityId: 'srv_continue_older',
    serverHttpBaseUrl: HOME, isCurrent: async () => true, ownCredentials: input.computer,
    createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
  const requester = readRequesterAccountActionContext(prepared?.authorization);
  if (!prepared || !requester) throw new Error('Expected the own request to be admitted');
  try {
    // The Account is Plain: whatever it writes, it writes without the kept key.
    expect(requester.credentials.encryption).toBeNull();
    const creationKey = SessionCreationKeyV1Schema.parse('continue-older');
    const deps = createCliActionDeps({
      token: requester.credentials.token, credentials: requester.credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
      sessionSpawnDirectTargetTransport: { machineId: 'machine',
        prepare: async () => { throw new Error('The folder check already prepared this target'); },
        spawnedSession: { spawn: vi.fn(), resolveSpawnSessionByNonce: vi.fn() } },
    });
    const result = await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} }, creationKey,
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine' },
      directory: { kind: 'path', path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: SOURCE, forkPoint: { type: 'latest' }, continuation: true },
      actionCaller: { kind: 'host' },
      // The computer has no separate probe for this Agent, so its own launch decides.
      invokeAgentReadinessAction: async () => ({ ok: true, result: { items: [], unavailable: [
        { agentId: 'codex', reason: 'probe_failed', errorCode: 'unknown-capability' }] } }),
      context: { externalActionExecutionAuthorization: prepared.authorization, serverIdentityId: 'srv_continue_older', sessionCreationPreparedTarget:
        { ok: true, directory: '/repo', directoryKind: 'path', directoryCreationRequired: false, checkout: null } },
    });
    return { result, births };
  } finally { await prepared.dispose(); }
}

it('continues an older encrypted Session in a new unencrypted one with the key its computer kept', async () => {
  const { result, births } = await continueOlderSession({ sender: kept(8, 'app'), computer: kept(8, 'computer') });

  expect({ result, births }).toMatchObject({ births: [expect.objectContaining({ encryptionMode: 'plain' })] });
  expect(births[0]?.dataEncryptionKey ?? null).toBeNull();
  expect(JSON.stringify(births[0])).toContain('the older question');
}, 60_000);

it.each([
  { label: 'holds another key', sender: kept(8, 'app'), computer: kept(9, 'computer') },
  { label: 'kept no key', sender: kept(8, 'app'), computer: { token: token('computer'), encryption: null } },
  { label: 'gets no proof of the kept key', sender: { token: token('app'), encryption: null }, computer: kept(8, 'computer') },
  { label: 'gets a proof made with another key', sender: kept(9, 'app'), computer: kept(8, 'computer') },
] satisfies readonly { label: string; sender: StoredCredentials; computer: StoredCredentials }[])(
  'creates nothing and names the missing key when the computer $label', async ({ sender, computer }) => {
    const { result, births } = await continueOlderSession({ sender, computer });

    expect(result).toEqual({ type: 'error', code: 'session_data_key_unavailable', retryable: false });
    expect(births).toEqual([]);
  }, 60_000);
