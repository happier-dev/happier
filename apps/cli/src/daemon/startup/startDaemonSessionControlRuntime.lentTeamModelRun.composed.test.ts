// Its module boundaries have to be in place before anything else loads them.
import { createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';

import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { sealMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import {
  computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialStoredV1, TeamCredentialDirectMaterialPayloadV1Schema,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TEAM_CREDENTIAL_ACTION_PATHS_V1 } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { matchesTeamCredentialProviderApplicationV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import {
  TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema,
  TeamCredentialResourceEntitledPageV1Schema, TeamCredentialResourceReadInputV1Schema,
} from '@happier-dev/protocol/teams/credentials/resourceV1';

import { projectExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { configuration } from '@/configuration';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { openDaemonSessionTeamCredentialProviderBinding } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { readSessionTeamCredentialApplications } from '@/session/services/sessionTeamCredentialProviderCatalog';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const sessionId = 'parent-session';
const lentKey = 'fixture-lent-key';
const ownKey = 'fixture-own-key';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

/** A guest's own Session on another person's computer, running on a Team model whose key was given to the guest. */
async function createGuestSession(encryption: 'e2ee' | 'plain', deliveryMode: 'direct' | 'brokered' = 'direct') {
  const fixture: Awaited<ReturnType<typeof createAttachedManagedRunFixture>> = await createAttachedManagedRunFixture({
    issuedRequester: true, requesterAccountId: 'guest',
    ...(encryption === 'e2ee' ? { requesterEncryption: 'e2ee' as const, coldProviderCatalog: true } : {}),
    requesterInstallationId: async () => (await readOrCreateInstallationIdentity()).installationId,
    browserStartup: {
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }),
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } } }) }),
      openTeamCredentialProviderBinding: input => openDaemonSessionTeamCredentialProviderBinding(input, {
        machineId: 'machine', accountId: 'account', serverId: 'home', serverHttpBaseUrl: 'https://home.test',
        credentials: fixture.credentials, happyHomeDir: configuration.happyHomeDir, controller: pluginReloadController, resolveTrustRoots: () => [],
      }),
    },
  });
  cleanups.push(fixture.cleanup);
  const requester = fixture.requester;
  if (!requester) throw new Error('Missing the guest');
  const { attribution } = requester.bootstrap;
  const { agentTargetKey, agentId } = fixture.fixture;
  const application = readSessionTeamCredentialApplications({ lease: fixture.fixture.lease, agentId, agentTargetKey })
    .filter(row => 'implementationIdentity' in row).find(row => row.implementationIdentity.localId === 'gateway');
  if (!application) throw new Error('The fixture Agent has no Provider');
  const credentialTransport = { id: 'bearer', protocols: [application.protocol] as const, uses: ['runtime'] as const,
    destination: { kind: 'httpHeader' as const, name: 'authorization', format: 'bearer' as const } };
  const sourceMember = { kind: 'provider_credential_slot' as const, connectionId: 'run-gateway', credentialSlotId: 'apiKey' };
  const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
  const material = (value: string) => TeamCredentialDirectMaterialPayloadV1Schema.parse({
    v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId: 'home', teamId: 'team', resourceId: 'shared-model',
    resourceRevision: 3, recipientAccountId: 'guest', sourceMember, sourceVersion: 'fixture-version',
    material: { kind: 'provider_api_key', value, runtimeBinding: { provider: { identity: application.implementationIdentity, definitionRevision: 1 },
      endpoints: [{ endpointTemplateId: application.endpointTemplateId, normalizedUrl: 'https://provider.example/v1',
        protocol: application.protocol, publicHeaders: {}, credentialTransport }] } },
  });
  const model = (modelId: string) => ({ kind: 'team_credential_provider_model' as const, resourceId: 'shared-model', teamId: 'team',
    deliveryMode, expectedResourceRevision: 3, agentTargetKey, modelId });
  const recorded = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'shared-model', teamId: 'team',
    deliveryMode, expectedResourceRevision: 3, providerModelSelection: { agentTargetKey, modelId: 'session-model' } };
  const home = { withdrawn: false, withdrawnModels: new Set<string>(), offered: ['session-model', 'other-model'],
    deniedModel: null as string | null, reads: [] as string[] };
  vi.mocked(fetchSessionByIdCompat).mockImplementation(async input => createSessionRecordFixture({ id: input.sessionId, encryptionMode: encryption,
    metadata: '{}', dataEncryptionKey: null, share: null, acceptedTeamCredentialBinding: recorded }));

  // The guest's own device sealed the key to this Session on this computer; the Home keeps it as long as the sharing stands.
  const installation = await readOrCreateInstallationIdentity();
  const { installationId } = installation;
  await updateMachineRegistration(current => ({ ...current, accountId: 'account', machineId: 'machine',
    machineIdByAccountId: { ...current.machineIdByAccountId, account: 'machine' }, confirmedByServer: true }), attribution.serverId);
  const sessionKey = tweetnacl.randomBytes(32);
  const installationXWingPk = await readInstallationXWingPublicKey(installation);
  const machineEnvelope = await sealAdmittedMachineInstallationDataKeyEnvelopeV1({
    dataKey: sessionKey, scope: { purpose: 'session', sessionId }, randomBytes: tweetnacl.randomBytes,
    installation: { homeId: 'home', accountId: 'account', machineId: 'machine', installationId, installationXWingPk },
  });
  const grant = await sealMachineSessionSecretGrantV1({
    sessionCipher: createSessionDataKeyCipher(sessionKey), issuer: { homeId: 'home', accountId: 'guest' },
    subject: { v: 1, kind: 'session', sessionId, machineId: 'machine', installationId,
      credential: { kind: 'teamCredential', teamId: 'team', resourceId: 'shared-model', resourceRevision: 3 } },
    installationXWingPublicKey: Buffer.from(installationXWingPk, 'base64url'),
    content: { kind: 'teamCredential', payload: material(lentKey) }, randomBytes: tweetnacl.randomBytes,
  });
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => new URL(String(url)).pathname !== `/v2/sessions/${sessionId}`
    ? get(url, options)
    : { status: 200, data: { session: { ...createSessionRecordFixture({ id: sessionId, encryptionMode: encryption, dataEncryptionKey: null }),
        acceptedTeamCredentialBinding: recorded }, accessKey: { machineEnvelope: machineEnvelope && encodeBase64(machineEnvelope) },
      restrictedRuntimeAdmission: { v: 1 } } });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  const guestBearer = `Bearer ${requester.bootstrap.credentials.token}`;
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    const path = new URL(String(url)).pathname;
    home.reads.push(path);
    if (path === `/v1/sessions/${sessionId}/machine-secret-grants`) {
      const { sealedContent: _sealed, ...subject } = grant;
      return { status: 200, data: home.withdrawn ? { ok: true, grants: [], withheld: [{ subject, reason: 'access_removed' }] } : { ok: true, grants: [grant] } };
    }
    const discover = path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1;
    if (discover || path === TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.entitled.list']) {
      expect(options?.headers?.Authorization).toBe(guestBearer);
      const batch = discover ? TeamCredentialResourceDiscoverInputV1Schema.parse(body) : undefined;
      const single = discover ? undefined : TeamCredentialResourceReadInputV1Schema.parse(body);
      const selectedResourceId = batch?.brokerModel?.resourceId ?? single?.resourceId;
      const selectedModelId = batch?.brokerModel?.modelId ?? single?.brokerModelId;
      if (selectedResourceId === 'shared-model' && selectedModelId === home.deniedModel) {
        return { status: 403, data: { error: 'model_not_allowed' } };
      }
      const { resources: [resource] } = TeamCredentialResourceEntitledPageV1Schema.parse({ resources: [{
        id: 'shared-model', teamId: 'team', resourceRevision: 3, displayName: null, readiness: { kind: 'available' }, recoveryAction: null,
        mayBroker: deliveryMode === 'brokered', mayReceiveDirect: deliveryMode === 'direct',
        directMaterialState: deliveryMode === 'direct' ? 'current' : 'never_delivered',
        sessionUsePolicy: 'personal_allowed', sourcePresentation: { kind: 'provider', provider: null },
        providerModels: home.offered.filter(modelId => modelId !== home.deniedModel)
          .map(modelId => ({ selection: model(modelId), application, descriptor: { id: modelId, name: modelId },
          sourceRevision: 'fixture-catalog', availability: 'available', sourceFacts: { endpoint: { id: application.endpointTemplateId, protocol: application.protocol,
            capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } },
          credential: { kind: 'apiKey', required: true, slotId: 'apiKey', transports: [credentialTransport] } },
          ...(deliveryMode === 'direct' ? { direct: { sourceMemberKey, sourceVersion: 'fixture-version' } } : {}) })),
      }] });
      const page = (query: Parameters<typeof matchesTeamCredentialProviderApplicationV1>[0] | undefined) => ({
        nextCursor: null, resources: [{ ...resource, providerModels: resource!.providerModels.filter(row =>
          query && matchesTeamCredentialProviderApplicationV1(query, row.application)) }],
      });
      if (single) return { status: 200, data: page(single.application) };
      if (batch?.applications) return { status: 200, data: { resources: [], nextCursor: null, failures: [], applicationPages: batch.applications.map(page) } };
      if (batch?.application) return { status: 200, data: { ...page(batch.application), failures: [] } };
      return { status: 200, data: { resources: batch?.resourceIds?.filter(id => !home.withdrawnModels.has(id))
        .map(id => ({ ...resource, id, providerModels: [] })), nextCursor: null, failures: [] } };
    }
    if (path === '/v2/teams/team/credential-resources/shared-model/direct-material') {
      // An encrypted person's value opens only with their own device's keys. A Run gets it from nobody else.
      if (encryption === 'e2ee' || home.withdrawn || options?.headers?.Authorization !== guestBearer) {
        return { status: 200, data: { status: 'unavailable', reason: 'access_removed' } };
      }
      const payload = material(ownKey);
      return { status: 200, data: { status: 'ready', recipientMode: 'plain', stored: createTeamCredentialDirectMaterialStoredV1({ payload, recipientMode: 'plain' }),
        expected: { homeServerIdentityId: 'home', teamId: 'team', resourceId: 'shared-model', resourceRevision: 3, recipientAccountId: 'guest',
          sourceMemberKey, sourceVersion: payload.sourceVersion } } };
    }
    return post(url, body, options);
  });
  if (encryption === 'e2ee') fixture.tracked.scopedSessionRequester = { attribution, homeServerIdentityId: 'home',
    sessionKeyDigest: digestScopedSessionKey(sessionId, sessionKey),
    start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'e2ee', accountId: 'guest', custodianAccountId: 'account', serverIdentityId: 'home', machineId: 'machine',
      installationId, requestId: 'guest-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      restrictedSessionSpawnCodec: true, sealsRequesterSignIn: true, restrictedSpawnBeforeActionSelection: [] } } };

  let snapshotId: string | undefined;
  const run = (operation: unknown) => fixture.dispatchRequest({ v: 1, context: { token: 'a'.repeat(43), sessionId, executionRunSnapshotId: snapshotId }, operation });
  const start = async (modelId: string) => {
    const acquired = await fixture.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: { kind: 'backend', backendId: agentId } });
    if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Missing the Run snapshot');
    snapshotId = acquired.result.snapshotId;
    try {
      const prepared = await run({ kind: 'execution_run.provider.prepare_v1', selection: { agentTargetKey, providerConnectionId: null, modelId },
        teamCredentialModel: model(modelId), backendTarget: { kind: 'backend', backendId: agentId }, agentId, runId: fixture.proof.executionRunId,
        controllerOccurrenceId: fixture.proof.executionRunOccurrenceId, expectedAccountSettingsScopeKey: fixture.proof.expectedAccountSettingsScopeKey });
      if (!prepared.ok) return { refused: prepared.error };
      if (prepared.result.kind !== 'execution_run.provider.prepared') throw new Error('Unexpected answer');
      if (!prepared.result.ok) return { refused: prepared.result.providerError };
      return { model: prepared.result.providerBinding?.model.id,
        key: prepared.result.environmentOverlay.find(entry => entry.name === 'RUN_PROVIDER_TOKEN')?.value };
    } finally {
      await fixture.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
    }
  };
  return { fixture, home, start, holdKey: () => { fixture.tracked.lentTeamModelMaterial = { grantRevision: 3, payload: material(lentKey) }; } };
}

it("runs an encrypted guest's Run on the directly shared model of their own Session, also after a restart of the computer", async () => {
  const { fixture, home, start, holdKey } = await createGuestSession('e2ee');
  holdKey();
  expect(await start('session-model')).toEqual({ model: 'session-model', key: lentKey });
  // A restarted daemon holds no key; the Session's own grant brings it again.
  fixture.tracked.lentTeamModelMaterial = undefined;
  expect(await start('session-model')).toEqual({ model: 'session-model', key: lentKey });
  expect(home.reads.filter(path => path.endsWith('/direct-material'))).toEqual([]);
}, 120_000);

it('runs another model of the same sharing only while the Home offers it to the guest', async () => {
  const { home, start } = await createGuestSession('e2ee');
  expect(await start('other-model')).toEqual({ model: 'other-model', key: lentKey });
  home.offered = ['session-model'];
  expect(await start('other-model')).toMatchObject({ refused: { code: 'team_credential_provider_selection_not_current' } });
}, 120_000);

it('carries the Home model policy refusal to a Run on its Session’s brokered share', async () => {
  const { home, start } = await createGuestSession('plain', 'brokered');
  home.deniedModel = 'other-model';
  const outcome = await start('other-model');
  expect(outcome).toMatchObject({ refused: { code: 'session_team_credential_binding_rejected',
    failureCause: { nativeErrorReason: 'model_not_allowed' } } });
  expect(projectExecutionRunError(outcome.refused)).toMatchObject({
    code: 'session_team_credential_binding_rejected',
    message: "This share doesn't allow that model. Choose another one.",
    details: { reason: 'model_not_allowed' },
  });
}, 120_000);

it('refuses the Run with its reason once the sharing was withdrawn after the Session began', async () => {
  const { home, start, holdKey } = await createGuestSession('e2ee');
  holdKey();
  home.withdrawn = true;
  expect(await start('session-model')).toMatchObject({ refused: { code: 'session_team_credential_binding_rejected',
    failureCause: { errorCode: 'access_removed' } } });
  expect(await start('other-model')).toMatchObject({ refused: { code: 'session_team_credential_binding_rejected' } });
}, 120_000);

it('opens the directly shared model of a guest without encryption with their own sign-in', async () => {
  const { home, start } = await createGuestSession('plain');
  expect(await start('session-model')).toEqual({ model: 'session-model', key: ownKey });
  home.withdrawn = true;
  expect(await start('session-model')).toMatchObject({ refused: { code: 'provider_account_grant_stale' } });
}, 120_000);

it.each(['e2ee', 'plain'] as const)("answers the next message of an open Run for that Run's own model (%s guest)", async encryption => {
  const { fixture, home, holdKey } = await createGuestSession(encryption);
  const ask = async (resourceId: string) => {
    const answer = await fixture.dispatch({ kind: 'execution_run.model_withdrawal.read_v1', model: { resourceId, teamId: 'team' } });
    return answer.ok && answer.result.kind === 'execution_run.model_withdrawal' ? answer.result.credentialScope : answer;
  };
  holdKey();
  expect([await ask('shared-model'), await ask('run-model')]).toEqual([null, null]);
  home.withdrawnModels.add('shared-model');
  expect([await ask('shared-model'), await ask('run-model')]).toEqual(['team', null]);
  // A restarted daemon holds no key and hears the Run's model from the message.
  fixture.tracked.lentTeamModelMaterial = undefined;
  expect(await ask('shared-model')).toBe('team');
  home.withdrawnModels = new Set(['run-model']);
  expect([await ask('shared-model'), await ask('run-model')]).toEqual([null, 'team']);
}, 120_000);
