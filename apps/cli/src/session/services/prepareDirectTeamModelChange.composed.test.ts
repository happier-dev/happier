import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { admitAccountWritePolicy, resolveAccountContentSecretKey, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openMachineSessionSecretGrantV1, SessionSecretGrantRequestV1Schema, SessionSecretGrantResultV1Schema, type SessionSecretGrantRequestV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialOtherV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { installationRecipientAnswerFixture, installationXWingSeedFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
// The Home is the boundary: key opening, owner metadata, admission and sealing stay real.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, ...http } };
});

const callSessionRpc = vi.hoisted(() => vi.fn());
// The Session's computer is the other boundary.
vi.mock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));

import { createSessionDataKeyCipher, encodeBase64, encrypt, getRandomBytes } from '@/api/encryption';
import type { Credentials } from '@/persistence';
import { createAccountEncryptionCurrentnessRequestFixture, createEncryptedSessionContentFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { setSessionModel } from './setSessionModel';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { readExternalActionSessionDirectTeamModelV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { handleActionsCommand } from '@/cli/commands/actions';
import { resolveAdmittedActionCliCommand } from '@/cli/commandRegistry';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';

afterEach(() => { http.get.mockReset(); http.post.mockReset(); });

const homeId = 'srv_model_key_home';
const accountId = 'member';
const sessionId = 'c123456789012345678901234';
const machineId = 'machine-1';
const installationId = 'installation-1';
const installation = installationKeyPairFixture(new Uint8Array(32).fill(7));
const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
type Person = Readonly<{ credentials: Credentials; machineKey: Uint8Array; contentRoot: Uint8Array; publicKey: Uint8Array }>;
function person(machineKey: Uint8Array, contentRoot: Uint8Array, recoverySecret?: Uint8Array): Person {
  const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
  return { machineKey, contentRoot, publicKey, credentials: { token, encryption: recoverySecret
    ? { type: 'legacy', secret: recoverySecret } : { type: 'dataKey', publicKey, machineKey, contentRoot } } };
}
const paired = person(new Uint8Array(32).fill(41), new Uint8Array(32).fill(42));
const recoverySecret = new Uint8Array(32).fill(43);
const signedInWithRecoveryKey = person(resolveAccountContentSecretKey({ type: 'legacy', secret: recoverySecret }),
  deriveAccountContentRootV2(recoverySecret), recoverySecret);
const selection = { kind: 'team_credential_provider_model' as const, teamId: 'team', resourceId: 'shared-model',
  expectedResourceRevision: 3, deliveryMode: 'direct' as const, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' };

/** The Home's answers. Its Session key is either the one the owner record names, or another one made with the Account's public key. */
function answerAsHome(servedKey: 'named by the owner' | 'another key', { credentials, machineKey, contentRoot, publicKey }: Person = paired,
  { viewOnly = false, fullInstallation = true }: Readonly<{ viewOnly?: boolean; fullInstallation?: boolean }> = {}) {
  const metadata = { machineId, path: '/project', host: 'host', flavor: 'codex' };
  const content = createEncryptedSessionContentFixture({ sessionId, metadata, machineKey, contentRoot, keyMadeByAccount: true });
  const otherKey = new Uint8Array(32).fill(66);
  if (!('ownerMetadata' in content)) throw new Error('Expected the layout-one fixture to contain an owner projection');
  const { ownerMetadata, ...sharedContent } = content;
  const record = createSessionRecordFixture({ id: sessionId, active: true, ...sharedContent,
    ...(viewOnly ? { share: { accessLevel: 'view' as const, canApprovePermissions: false } } : { ownerMetadata }),
    ...(servedKey === 'another key' ? {
      metadata: encodeBase64(encrypt(otherKey, 'dataKey', projectSessionSharedMetadataV1({ metadata }))),
      dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', dataKey: otherKey,
        predecessorPublicKey: publicKey, randomBytes: getRandomBytes })),
    } : {}) });
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  const authorizedModels: unknown[] = [];
  const grants: SessionSecretGrantRequestV1[] = [];
  const opened: string[] = [];
  http.get.mockImplementation(async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/account/encryption/currentness') return await readCurrentness();
    if (pathname === '/v2/account/settings') return { status: 200, data: { version: 1, content: {
      t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'account_settings', material: { type: 'dataKey', machineKey },
        payload: { schemaVersion: 2, actionsSettingsV1: { v: 1, actions: {} } }, randomBytes: getRandomBytes,
      }),
    } } };
    if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: record } };
    throw new Error(`Unexpected GET ${pathname}`);
  });
  http.post.mockImplementation(async (url: string, body: unknown) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/actions/session.model.set/execution-authorization') {
      const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      authorizedModels.push(readExternalActionSessionDirectTeamModelV1('session.model.set', envelope));
      return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'home-authorization', installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId),
          accessClass: fullInstallation ? 'full' : 'restricted' },
        binding: { accountId, authentication: { kind: 'terminal', tokenEpoch: 0 }, serverIdentityId: homeId, machineId,
          custodianAccountId: 'computer-owner', installationId, accountEncryptionMode: 'e2ee', actionId: 'session.model.set',
          requestId: envelope.requestId, target: envelope.target, sessionDirectTeamModel: selection, sessionDirectTeamModelNeedsGrant: true,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
      }) };
    }
    if (pathname === `/v1/sessions/${sessionId}/machine-secret-grants`) {
      const request = SessionSecretGrantRequestV1Schema.parse(body);
      grants.push(request);
      return { status: 200, data: SessionSecretGrantResultV1Schema.parse({ ok: true, grants: [], ...(request.operation === 'set' ? {
        metadataWrite: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: record.metadataVersion + 1 },
          agentState: { version: record.agentStateVersion } },
      } : {}) }) };
    }
    if (pathname === '/v2/teams/team/credential-resources/shared-model/direct-material') {
      opened.push(pathname);
      const payload = { v: 1 as const, domain: 'happier.team-credential-direct-material' as const, homeServerIdentityId: homeId,
        teamId: selection.teamId, resourceId: selection.resourceId, resourceRevision: 3, recipientAccountId: accountId,
        sourceMember: { kind: 'connected_account' as const, service: { pluginId: 'acme.gateway', localId: 'service' }, connectedAccountId: 'team-account' },
        sourceVersion: 'source-version', material: { kind: 'qualified_connected_account' as const,
          credential: { v: 1 as const, values: { accessToken: 'team-value' } }, configuration: null, authenticationModeId: 'token' } };
      const { homeServerIdentityId, teamId, resourceId, resourceRevision, recipientAccountId, sourceVersion } = payload;
      return { status: 200, data: { status: 'ready', recipientMode: 'e2ee',
        stored: createTeamCredentialDirectMaterialOtherV1({ payload, recipientPublicKey: await deriveAccountXWingDraft11PublicKey(contentRoot),
          kem: await loadXWingDraft11(), randomBytes: getRandomBytes }),
        expected: { homeServerIdentityId, teamId, resourceId, resourceRevision, recipientAccountId, sourceVersion,
          sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(payload.sourceMember) } } };
    }
    throw new Error(`Unexpected POST ${pathname}`);
  });
  return { grants, opened, authorizedModels };
}

const change = ({ credentials }: Person = paired) => setSessionModel({ credentials, idOrPrefix: sessionId, modelId: selection.modelId, teamCredentialModel: selection,
  applyTiming: 'next_prompt', context: { serverIdentityId: homeId } });

it.each([
  ['paired, Full', paired, true],
  ['signed in with a recovery key, Full', signedInWithRecoveryKey, true],
  ['paired, unsigned Restricted', paired, false],
] as const)(
  'seals the shared value with the Session key its owner record names (%s)', async (_name, owner, fullInstallation) => {
  const home = answerAsHome('named by the owner', owner, { fullInstallation });
  await expect(change(owner)).resolves.toMatchObject({ ok: true, status: 'intent_updated' });
  expect(home.opened).toHaveLength(1);
  expect(home.grants.map(request => request.operation)).toEqual(['pick', 'set']);
  const written = home.grants[1];
  if (written?.operation !== 'set') throw new Error('Expected the sealed value');
  await expect(openMachineSessionSecretGrantV1({ issuer: { homeId, accountId }, grant: written.grants[0]!, machineId, installationId, sessionId,
    installationXWingSeed: installationXWingSeedFixture(installation.publicKey), sessionCipher: createSessionDataKeyCipher(new Uint8Array(32).fill(44)),
  })).resolves.toMatchObject({ kind: 'teamCredential', payload: { material: { credential: { values: { accessToken: 'team-value' } } } } });
});

it('sets the exact Team model for a Session owner on another Account’s computer through the Action', async () => {
  const home = answerAsHome('named by the owner');
  const { kind: _kind, ...route } = selection;
  const executor = createActionExecutor(createCliActionDeps({ credentials: paired.credentials, token, sessionId,
    mode: 'e2ee', ctx: null }));

  await expect(executor.execute('session.model.set', {
    sessionId, modelSelection: { source: 'team_resource', ...route }, applyTiming: 'next_prompt',
  }, { surface: 'cli', defaultSessionId: sessionId, serverIdentityId: homeId }))
    .resolves.toMatchObject({ ok: true, result: { status: 'intent_updated' } });

  expect(home.authorizedModels).toEqual([selection]);
  expect(home.grants.map(request => request.operation)).toEqual(['pick', 'set']);
});

it.each(['actions invoke', 'session set-model'] as const)('sets a shared Team model through %s', async (entry) => {
  const home = answerAsHome('named by the owner');
  const { kind: _kind, ...route } = selection;
  const input = JSON.stringify({ modelSelection: { source: 'team_resource', ...route }, applyTiming: 'next_prompt',
    ...(entry === 'actions invoke' ? { sessionId } : {}) });
  const deps = {
    readCredentialsFn: async () => paired.credentials,
    createExecutorFn: (options: Parameters<typeof createCliActionExecutorFromCredentials>[0]) =>
      createCliActionExecutorFromCredentials({ ...options, serverIdentityId: homeId }),
  };
  const args = ['--input-json', input, '--json'];
  const output = captureConsoleJsonOutput<unknown>();
  const previousExitCode = process.exitCode;
  try {
    if (entry === 'actions invoke') {
      await handleActionsCommand(['invoke', 'session.model.set', ...args], deps);
    } else {
      const argv = ['session', 'set-model', sessionId, ...args];
      const command = await resolveAdmittedActionCliCommand(argv);
      if (!command) throw new Error('Expected the compiled set-model command');
      await runCompiledActionCliCommand({ command, argv, deps });
    }
    const result = output.json();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, data: { status: 'intent_updated' } });
  } finally {
    output.restore();
    process.exitCode = previousExitCode;
  }
  expect(home.authorizedModels).toEqual([selection]);
  expect(home.grants.map(request => request.operation)).toEqual(['pick', 'set']);
});

it('refuses a requester with a view-only Session share before borrowing the Team credential', async () => {
  const home = answerAsHome('named by the owner', paired, { viewOnly: true });
  const { kind: _kind, ...route } = selection;
  const executor = createActionExecutor(createCliActionDeps({ credentials: paired.credentials, token, sessionId: '',
    mode: 'e2ee', ctx: null }));

  const outcome = await executor.execute('session.model.set', {
    sessionId, modelSelection: { source: 'team_resource', ...route }, applyTiming: 'next_prompt',
  }, { surface: 'cli', authority: 'present_user', serverIdentityId: homeId });

  expect(outcome).toMatchObject({ ok: false, errorCode: 'unsupported' });
  expect(home.authorizedModels).toEqual([]);
  expect(home.opened).toEqual([]);
  expect(home.grants).toEqual([]);
});

it('opens and sends nothing when the served key is not the one the owner record names', async () => {
  const home = answerAsHome('another key');
  const outcome = await change().catch((error: unknown) => error);
  expect(home.opened).toEqual([]);
  expect(home.grants).toEqual([]);
  expect(outcome).toMatchObject({ code: 'content_unavailable' });
});

it('gives a directly shared model back with its value when the own model for the next message is cancelled', async () => {
  const home = answerAsHome('named by the owner');
  const { kind: _kind, ...route } = selection;
  callSessionRpc.mockResolvedValue({ ok: true, status: 'applied',
    activeSelection: { agentTargetKey: selection.agentTargetKey, providerConnectionId: null, modelId: selection.modelId },
    unsavedIntent: { updatedAt: 9, ref: { source: 'team_resource', ...route } } });
  await expect(setSessionModel({ credentials: paired.credentials, idOrPrefix: sessionId, unarm: true, context: { serverIdentityId: homeId } }))
    .resolves.toMatchObject({ ok: true, status: 'applied' });
  expect(home.opened).toHaveLength(1);
  expect(home.grants.map(request => request.operation)).toEqual(['pick', 'set']);
});
