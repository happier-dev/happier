import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { computeExternalActionRequestEnvelopeDigestV1, ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionAutomationInvocationV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeBase64 } from '@/api/encryption';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { enrollPresetRecipient } from '../../../../../../packages/protocol/src/machines/managed/managedMachinePresetContentV1.testkit';
import { createLegacyAccountEncryptionCurrentnessFixture } from '../../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';

// Home's HTTP answers are the boundary; the CLI's own dispatch stays real.
const home = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('axios', async (importOriginal) => {
  const axios = await importOriginal<typeof import('axios')>();
  const { answerOtherComputerSignIn } = await import('@/testkit/http/otherComputerSignIn');
  return { ...axios, default: Object.assign(axios.default.create(), {
    get: (...args: unknown[]) => home.get(...args),
    post: (url: string, body: unknown, config?: Readonly<{ headers?: unknown }>) => answerOtherComputerSignIn(url, body, config) ?? home.post(url, body, config),
  }) };
});
import { dispatchRequesterSessionSpawnNewRpc } from './machineRpc';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

afterEach(() => { home.get.mockReset(); home.post.mockReset(); });

/** The computer's keys, signed by Alice, who set it up. */
async function createInstallation() {
  const { census: { signedXWingRecipient, recipientEd25519Pk } } = await enrollPresetRecipient('srv_home', 'alice', 72, randomBytes);
  if (!signedXWingRecipient || !recipientEd25519Pk) throw new Error('Expected the enrolled owner');
  const signing = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(3));
  const recipient = await createXWingDraft11Recipient(randomBytes(32));
  const installationId = 'alice-installation';
  const installationPublicKey = Buffer.from(signing.publicKey).toString('base64url');
  const installationXWingPublicKey = Buffer.from(recipient.publicKey).toString('base64url');
  const installationBinding = await signMachineInstallationBindingV1({ recoverySecret: new Uint8Array(32).fill(72),
    accountMlDsa65Pk: signedXWingRecipient.binding.mlDsa65Pk, randomBytes,
    payload: { v: 1, homeId: 'srv_home', accountId: 'alice', machineId: 'alice-machine', installationId,
      installationEd25519Pk: installationPublicKey, installationXWingPk: installationXWingPublicKey } });
  if (!installationBinding) throw new Error('Expected the signed installation');
  return { signing, xWing: { recipient, kem: await loadXWingDraft11() },
    published: { installationId, installationPublicKey, installationXWingPublicKey, installationBinding,
      custodianRecipient: { recipientEd25519Pk, signedXWingRecipient } } };
}

const agent = { kind: 'session' as const, sessionId: 'bob-session-here', starterDepth: 0, turnDepth: 0 };
const scmGitIdentity = { name: 'Guest Commit Author', email: 'guest-author@example.test' };
it.each([
  { who: 'their Agent', mode: 'plain', context: { surface: 'agent', authority: 'account_automation', actionCaller: agent } },
  { who: 'a connected assistant', mode: 'plain', context: { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } } },
  { who: 'the Agent of an encrypted Account', mode: 'e2ee', context: { surface: 'agent', authority: 'account_automation', actionCaller: agent } },
] satisfies readonly Readonly<{ who: string; mode: 'plain' | 'e2ee'; context: ActionExecutorContext }>[])('starts a Session on a Full computer shared with a person when $who asks, without that person\'s sign-in', async ({ mode, context }) => {
  const installation = await createInstallation();
  const secret = new Uint8Array(32).fill(23);
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 7,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const access = { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready' };
  home.get.mockImplementation(async (address: string) => {
    const { pathname } = new URL(address);
    if (pathname === '/v2/account/settings') return { status: 200, data: mode === 'plain'
      ? { version: 1, content: { t: 'plain', v: { scmGitIdentity } } } : { version: 0, content: null } };
    // Bob chose no default AI account for the Agent.
    if (pathname === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: { status: 'absent' } };
    if (pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: { v: 1, rows: [] } };
    if (pathname === '/v1/machines') return { status: 200, data: [{ id: 'alice-machine', kind: 'persistent', active: true,
      revokedAt: null, replacedByMachineId: null, access }] };
    if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'bob', timestamp: 1, firstName: null, lastName: null, avatar: null, github: null } };
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { ...createAccountEncryptionCurrentnessFixture({ mode, settingsVersion: 0,
      ...(mode === 'e2ee' ? { contentKeyFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint } : {}) }),
      accountScopedWriteV2At: 1 } };
    return { status: 200, data: { machine: { storageMode: 'plain', id: 'alice-machine', kind: 'persistent', active: true, revokedAt: null,
      replacedByMachineId: null, installationId: 'alice-installation', installationPublicKey: encodeBase64(installation.signing.publicKey), accessClass: 'full', access,
      dataEncryptionKey: encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: null }))) } } };
  });
  const asked: unknown[] = [];
  const sent: unknown[] = [];
  const births: unknown[] = [];
  home.post.mockImplementation(async (address: string, body: unknown) => {
    // Bob has no Project in that folder.
    if (new URL(address).pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return { status: 200, data: { status: 'listed', rows: [], coverage: 'complete' } };
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
    if (address.endsWith('/execution-authorization')) {
      asked.push(body);
      return { status: 200, data: { v: 1, token: 'home-proof', binding: { accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 7 },
        custodianAccountId: 'alice', serverIdentityId: 'srv_home', machineId: 'alice-machine', installationId: 'alice-installation',
      accountEncryptionMode: mode, restrictedTarget: true,
        ...(request.envelope.v === 2 && request.envelope.machineRuntimeDemand ? { machineRuntimeDemand: request.envelope.machineRuntimeDemand } : {}),
        ...(mode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: request.restrictedSpawnBeforeActionSelection } : {}),
        actionId: 'session.spawn_new', requestId: request.envelope.requestId,
        target: request.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) },
      installationRecipient: { ...installation.published, accessClass: 'full' } } };
    }
    sent.push(body);
    const execution = { ok: true as const, result: { type: 'success', disposition: 'created', sessionId: 'bob-session-there',
      executionTarget: { serverId: 'home', machineId: 'alice-machine' }, organizationPlacement: { sectionId: null, tagIds: [] },
      initialInput: { status: 'notRequested' } } };
    const { envelope, executionAuthorization } = request;
    if (envelope.v === 1) {
      expect(envelope.startValues?.gitIdentity).toEqual(scmGitIdentity);
      return { status: 200, data: { v: 1, actionId: 'session.spawn_new', requestId: envelope.requestId, execution } };
    }
    // Alice's computer opens the start with its own keys and finds the new Session's key, but no sign-in.
    if (!executionAuthorization) throw new Error('Expected the start Home admitted');
    const sealed = { authorization: executionAuthorization, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: 'srv_home', installationXWing: installation.xWing };
    expect(openExternalActionRequesterAccountContextV1({ ...sealed, purpose: { kind: 'external_action' } })).toBeNull();
    const opened = openManagedControllerActionCodecV1({ ...sealed, includeInvocation: true });
    if (!opened) throw new Error('Expected the start this computer can open');
    births.push(opened.restrictedSessionBirth);
    expect(JSON.stringify(opened)).not.toContain(token);
    const binding = { serverIdentityId: 'srv_home', accountId: 'bob', authentication: { kind: 'account' as const, tokenEpoch: 7 },
      actionId: 'session.spawn_new' as const, requestId: envelope.requestId, target: { kind: 'machine' as const, machineId: 'alice-machine' } };
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding,
      material: opened.material })?.input).toMatchObject({ creationKey: 'agent-start' });
    return { status: 200, data: prepareExternalActionResponseV2({ request: envelope, binding, material: opened.material,
      executedMachineId: 'alice-machine', randomBytes, execution }).response };
  });

  const result = await dispatchRequesterSessionSpawnNewRpc({ credentials: { token, encryption: mode === 'e2ee' ? { type: 'legacy', secret } : null, credentialProvenance: 'stored_session' },
    serverId: 'home', serverUrl: 'https://api.example.test', serverIdentityId: 'srv_home',
    // The executor has already chosen the person's own Before rules: here, none.
    context: { ...context, actionAutomationAdmission: createActionAutomationInvocationV1({ actionId: 'session.spawn_new', context,
      selection: { status: 'ready', subjects: [], before: [], after: [] }, port: createEmptyActionAutomationPort('bob') }) },
    input: { executionTarget: { serverId: 'home', machineId: 'alice-machine' }, creationKey: 'agent-start', directory: { kind: 'path', path: '/workspace' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } });

  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'bob-session-there' } });
  // The Agent isn't the person, so the person's computer asks for a start without their sign-in and sends none.
  expect(asked).toEqual([expect.objectContaining({ startsWithoutSignIn: true })]);
  expect(sent).toHaveLength(1);
  expect(births).toEqual(mode === 'e2ee' ? [expect.objectContaining({ sessionDataKey: expect.any(String) })] : []);
  if (mode === 'plain') expect(JSON.stringify(sent)).not.toContain('requesterAccountContext');
  expect(JSON.stringify(sent)).not.toContain(token);
});
