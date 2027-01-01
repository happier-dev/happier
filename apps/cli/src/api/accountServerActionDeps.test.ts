import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  API_TOKEN_FULL_GRANT_V1,
  createActionExecutor,
  deriveBoxPublicKeyFromSeed,
  decodeBase64,
  encodeBase64,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  encodeExternalActionResolvedTargetV1,
  openEncryptedDataKeyEnvelopeV1,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  openPublicShareDataKeyV1,
  type ArtifactPublicLinkIssuedV1,
  PUBLIC_SHARE_ENCRYPTED_DATA_KEY_CURRENT_V0_BYTES,
  sealEncryptedDataKeyEnvelopeV1,
  SetSessionAccessGrantRequestV1Schema,
  signAccountContentKeyBindingV1,
  FeaturesResponseSchema,
} from '@happier-dev/protocol';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams';
import { createManagedMachinePresetPreparationBindingV1 } from '@happier-dev/cli-common/machines/managed';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { projectAdmittedManagedMachinePresetForRecipientV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachinePresetCreateInputV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { encrypt, getRandomBytes } from './encryption';

import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import {
  createAccountEncryptionCurrentnessFixture,
  createAccountEncryptionCurrentnessRequestFixture,
  createAccountSealCurrentnessFixture,
  createCurrentSessionProjectionRecordFixture,
  createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';
import type { Credentials } from '@/persistence';
import { readOwnAccountXWingPublicKey } from './encryption/resourceDataKey';
import { sealHistoricalPresetFixture } from '../../../../packages/protocol/src/machines/managed/managedMachinePresetContentV1.testkit';
import { createAccountServerActionDeps } from './accountServerActionDeps';
import { createCliPrivateLabelActionOpener } from './privateLabels';
import { createArtifactOwnerRecipientFixture } from './artifacts/accountArtifactStore.testkit';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import * as machineRpcTransport from '@/session/transport/rpc/machineRpc';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { discoverLocalServiceRunTargets } from '@/daemon/local/services/launch/runTargets';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { resolveSessionEncryptionContextFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { updateSettings } from '@/persistence';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { getActiveProjectAccountRowsSnapshot, readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildActionExecuteResultFromRecordedApprovalExecution, buildApprovalDecisionResult, projectSettledApprovalExecution } from '@happier-dev/protocol/actions/executor/approvalResults';
import { projectApprovalExecutionFailureV2, readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { decodeExternalActionHttpBodyV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { requesterActionContext, type RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

/** Owner-row fields whose shared metadata opens under the Session key, so a reseal can prove the key is this Session's. */
function sessionKeyBoundRowFields(params: Readonly<{ sessionDataKey: Uint8Array; ownerMachineKey: Uint8Array }>) {
  const opened = createSessionOwnerMetadataV1({ metadata: { path: '/work', host: 'holder' } });
  if (!opened.ok) throw new Error('Expected owner metadata fixture');
  return {
    metadataLayoutVersion: 1 as const,
    metadata: encodeBase64(encrypt(params.sessionDataKey, 'dataKey', { v: 1 })),
    share: null,
    ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'dataKey', machineKey: params.ownerMachineKey },
      ownerMetadata: opened.ownerMetadata, randomBytes: getRandomBytes }),
  };
}

function createAccountProjectWorkerActionDeps(input: Parameters<typeof createAccountServerActionDeps>[0]) {
  const ctx = input.credentials ? resolveSessionEncryptionContextFromCredentials(input.credentials) : null;
  // This global fixture binds no Session. Account encryption is still read by its real HTTP owner.
  const cryptoContext = ctx ? { mode: 'e2ee' as const, ctx } : { mode: 'plain' as const, ctx: null };
  return createCliActionDeps({
    ...input,
    ...cryptoContext,
    sessionId: 'cli-global',
    projectWorkerAccountAction: createAccountServerActionDeps(input).projectWorkerAction,
  });
}

function createWorkerPreferenceCustodyExecutor(input: Parameters<typeof createAccountServerActionDeps>[0]) {
  // This Account user explicitly waived confirmation for this Action on CLI.
  // Keep the actual shared approval policy; a confirmation hint is not a waiver.
  const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {},
    approvalWaivedSurfaces: { 'projects.worker.preferences.set': ['cli'] } });
  return createActionExecutor({
    ...createAccountProjectWorkerActionDeps(input),
    readActionsSettings: () => settings,
  });
}

function ownerSessionAccessGrants(grants: readonly unknown[] = []) {
  return {
    visibility: 'complete' as const,
    owner: {
      kind: 'account' as const,
      accountId: 'owner-account',
      firstName: 'Owner',
      lastName: null,
      username: 'owner',
      avatarUrl: null,
    },
    effectiveAccess: {
      v: 1 as const,
      level: 'owner' as const,
      capabilities: {
        readTranscript: true,
        submitAgentInput: true,
        editSessionRecords: true,
        approveRuntimePermissions: true,
        manageAccess: true,
        managePermissionDelegation: true,
        managePublicLink: true,
        archiveSession: true,
        renameSession: true,
        assignResponsibility: true,
        stopSession: true,
        deleteSession: true,
      },
      sources: [{ kind: 'owner' as const }],
    },
    primaryTeamId: null,
    grants,
  };
}

const archivedTeamSummary = {
  id: 'team-1',
  name: 'Platform',
  description: null,
  logo: null,
  archivedAt: 1,
  recovery: null,
  policy: {
    v: 1,
    sessionCreationPolicy: 'private_default',
    externalSharingPolicy: 'allowed',
    defaultSessionHistoryAccess: 'from_membership',
    admissionMode: 'invite_only',
    authenticationPolicy: null,
  },
  viewerRole: 'owner',
  capabilities: NO_TEAM_CAPABILITIES_V1,
  admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
  counts: null,
} as const;

function managedIdentityProviderFixture() {
  return {
    v: 1 as const,
    owner: { kind: 'home' as const },
    id: 'provider-1',
    kind: 'oidc' as const,
    displayName: 'Corporate OIDC',
    enabled: false,
    firstEnabledAt: null,
    securityRevision: 2,
    revision: 3,
    config: {
      v: 1 as const,
      kind: 'oidc' as const,
      issuer: 'https://id.example.test',
      clientId: 'happier',
      clientAuthenticationMethod: 'client_secret_post' as const,
      scopes: 'openid profile email',
      httpTimeoutSeconds: 15,
      claims: { login: 'preferred_username', email: 'email', groups: 'groups' },
      allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
      fetchUserInfo: true,
      storeRefreshToken: false,
      ui: { buttonColor: null, iconHint: null },
    },
    secret: { configured: true, health: 'configured' as const },
    lastSuccessfulTest: null,
    createdByAccountId: 'account-1',
    createdAt: 1,
    updatedAt: 2,
    teamConsumers: [],
  };
}

describe('Account API token HTTP adapter', () => {
  let app = fastify();
  let restore = () => {};
  let routeErrors: Error[] = [];
  beforeEach(() => {
    app = fastify();
    routeErrors = [];
    app.addHook('onError', async (_request, _reply, error) => { routeErrors.push(error); });
    restore = installAxiosFastifyAdapter({ app, origin: 'http://account.test' });
  });
  afterEach(async () => { restore(); await app.close(); });

  it.each(['transport_timeout', 'transport_error', 'acknowledgement_schema'] as const)(
    'retains only bounded Account HTTP %s diagnostics through durable approval settlement and read', category => {
      const actionId = 'machines.managed.cancel';
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'cli' }, summary: 'Cancel creation', actionId,
        actionArgs: { homeId: 'srv_managed', managedId: 'waiting', expectedIntentRevision: 0 },
        executionOriginV1: { v: 1, actionId, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
          serverId: 'home', requestId: 'cancel-request' } });
      const failure = { ok: false as const, errorCode: 'outcome_unknown', error: 'outcome_unknown', effectAttempted: true, details: { category } };
      const execution = projectApprovalExecutionFailureV2({ request, failure, executedAtMs: 2 });
      expect(execution).toMatchObject({ effectAttempted: true, ok: false, details: { category } });
      const stored = ApprovalRequestV2Schema.parse({ ...request, status: 'failed', updatedAtMs: 2,
        decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' }, execution });
      expect(readApprovalExecutionFailure(stored)).toEqual(failure);
      expect(projectApprovalExecutionFailureV2({ request, executedAtMs: 2,
        failure: { ...failure, details: { category, private: 'private-response' } } })).not.toHaveProperty('details');
      const machinePlaced = ApprovalRequestV2Schema.parse({ ...request, actionId: 'machines.managed.inspect',
        actionArgs: { homeId: 'srv_managed', managedId: 'waiting' },
        executionOriginV1: { ...request.executionOriginV1, actionId: 'machines.managed.inspect' } });
      expect(projectApprovalExecutionFailureV2({ request: machinePlaced, failure, executedAtMs: 2 })).not.toHaveProperty('details');
    });

  it('allows server-owned transaction recovery beyond the former Account HTTP cutoff', async () => {
    // Actual HTTP is necessary: the in-process Axios adapter does not enforce timeouts.
    // The response is valid after the old 15s cutoff; no server budget is enlarged.
    const adapter = axios.defaults.adapter;
    axios.defaults.adapter = axios.getAdapter('http');
    app.post('/v1/machines/managed/actions/cancel', async () => {
      await new Promise(resolve => setTimeout(resolve, 15_250));
      return { machine: { id: 'waiting', homeId: 'srv_managed', custodianAccountId: 'account',
        controller: { machineId: 'offline-controller', installationId: 'installation' },
        launch: { provider: { pluginId: 'machine.example', localId: 'vm' }, schemaVersion: 1, name: 'Waiting VM', choices: {} },
        allocation: 'confirmed-absent', creationState: 'canceled', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } satisfies ManagedMachineV1 };
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const executor = createActionExecutor(createAccountServerActionDeps({ token: 'interactive', serverId: 'home',
        serverIdentityId: 'srv_managed', serverHttpBaseUrl: origin }) as Parameters<typeof createActionExecutor>[0]);
      expect(await executor.execute('machines.managed.cancel', { homeId: 'srv_managed', managedId: 'waiting',
        expectedIntentRevision: 0 }, { surface: 'cli', authority: 'present_user', bypassApprovals: true }))
        .toMatchObject({ ok: true, result: { machine: { creationState: 'canceled', intentRevision: 1 } } });
    } finally { axios.defaults.adapter = adapter; }
  }, 30_000);

  it.each(['confirmed', 'malformed'] as const)('dispatches approved Account managed effects with %s acknowledgement', async acknowledgement => {
    const homeId = 'srv_managed';
    const machine = { id: 'waiting', homeId, custodianAccountId: 'account',
      controller: { machineId: 'offline-controller', installationId: 'installation' },
      launch: { provider: { pluginId: 'machine.example', localId: 'vm' }, schemaVersion: 1, name: 'Waiting VM', choices: {} },
      allocation: 'confirmed-absent', creationState: 'canceled', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    } satisfies ManagedMachineV1;
    const bodies: unknown[] = [];
    app.post('/v1/machines/managed/actions/cancel', async request => {
      expect(request.headers.authorization).toBe('Bearer interactive');
      bodies.push(request.body);
      return acknowledgement === 'confirmed' ? { machine } : {};
    });
    app.post('/v1/machines/managed/actions/setup.skip', async request => {
      bodies.push(request.body);
      return machine;
    });
    const executor = createActionExecutor(createAccountServerActionDeps({ token: 'interactive', serverIdentityId: homeId,
      serverId: 'route-managed', serverHttpBaseUrl: 'http://account.test' }) as Parameters<typeof createActionExecutor>[0]);
    // The approval owner replays with confirmation already admitted; HTTP is
    // the only substituted boundary, while family routing and schemas stay real.
    const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true } as const;
    const target = { homeId, managedId: machine.id, expectedIntentRevision: 0 };
    expect(await executor.execute('machines.managed.cancel', target, context)).toEqual(acknowledgement === 'confirmed'
      ? { ok: true, result: { machine } }
      : { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'acknowledgement_schema' } });
    expect(await executor.execute('machines.managed.setup.skip', target, context)).toEqual({ ok: true, result: machine });
    expect(await executor.execute('machines.managed.inspect', { homeId, managedId: machine.id }, context))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(bodies).toEqual([target, target]);
  });

  it('preserves the Home confirmed rollback code for an approved managed Cancel', async () => {
    app.post('/v1/machines/managed/actions/cancel', async (_request, reply) => reply.code(503).send({
      error: 'database_transaction_conflict_exhausted', statusCode: 503,
    }));
    const executor = createActionExecutor(createAccountServerActionDeps({ token: 'interactive', serverId: 'home',
      serverIdentityId: 'srv_managed', serverHttpBaseUrl: 'http://account.test' }) as Parameters<typeof createActionExecutor>[0]);
    expect(await executor.execute('machines.managed.cancel', { homeId: 'srv_managed', managedId: 'waiting',
      expectedIntentRevision: 0 }, { surface: 'cli', authority: 'present_user', bypassApprovals: true }))
      .toEqual({ ok: false, errorCode: 'database_transaction_conflict_exhausted', error: 'database_transaction_conflict_exhausted' });
  });

  it.each([
    { code: 'ECONNABORTED', category: 'transport_timeout' },
    { code: 'ECONNRESET', category: 'transport_error' },
  ])('diagnoses approved Cancel uncertainty as $category without retaining transport content', async ({ code, category }) => {
    const adapter = axios.defaults.adapter;
    axios.defaults.adapter = async () => { throw Object.assign(new Error('private-transport-body'), { code,
      config: { headers: { Authorization: 'private-bearer' } }, response: { data: 'private-response' } }); };
    try {
      const executor = createActionExecutor(createAccountServerActionDeps({ token: 'private-token', serverId: 'home',
        serverIdentityId: 'srv_managed', serverHttpBaseUrl: 'http://account.test' }) as Parameters<typeof createActionExecutor>[0]);
      const result = await executor.execute('machines.managed.cancel', { homeId: 'srv_managed', managedId: 'waiting',
        expectedIntentRevision: 0 }, { surface: 'cli', authority: 'present_user', bypassApprovals: true });
      expect(result).toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category } });
      expect(JSON.stringify(result)).not.toContain('private-');
    } finally { axios.defaults.adapter = adapter; }
  });

  it('dispatches preset Actions to the fixed Home and retains typed revision/refusal outcomes', async () => {
    const bodies: unknown[] = [];
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    const preset = { id: 'preset-a', homeId: 'srv_preset', revision: 1,
      owner: { kind: 'account', accountId: 'owner' },
      contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v: { v: 1, name: 'Guest',
        launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'guest', choices: { cores: 2 } } } },
      controller: { machineId: 'host-a', installationId: 'installation-a' },
    } as const;
    const patch = { content: { t: 'plain', v: { ...preset.content.v, name: 'Draft' } }, recipients: [] } as const;
    // Restore retains a cold, settled preparation even after its provider is unavailable.
    const restoredPreset = { ...preset, content: { t: 'plain', v: { ...preset.content.v,
      prepared: { operationId: 'previous-prepare', status: 'cancelled', binding: createManagedMachinePresetPreparationBindingV1({
        content: { ...preset.content.v, launch: { ...preset.content.v.launch,
          provider: { pluginId: 'acme.removed-image-provider', localId: 'removed' } } },
        machineId: 'prepare-host', cliIdentity: 'previous-cli', credentialConfigurations: [],
      }) },
    } } } as const;
    let presetAvailable = false;
    let additiveList = false;
    app.post('/v1/machines/presets/list', async (request) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      bodies.push(request.body);
      return additiveList
        ? { kind: 'listed', presets: [{ ...preset, newerPreset: true }], newerPage: true }
        : { kind: 'listed', presets: [] };
    });
    app.post('/v1/machines/presets/update', async (request, reply) => {
      bodies.push(request.body);
      return reply.code(409).send({ kind: 'conflict', currentRevision: 3 });
    });
    app.post('/v1/machines/presets/get', async (_request, reply) => presetAvailable
      ? { kind: 'found', preset: restoredPreset } : reply.code(404).send({ kind: 'refused', code: 'preset_not_found' }));
    app.post('/v1/machines/presets/archive', async (request, reply) => {
      bodies.push(request.body);
      return reply.code(403).send({ kind: 'refused', code: 'permission_denied' });
    });
    for (const verb of ['create', 'restore']) {
      app.post(`/v1/machines/presets/${verb}`, async (request) => { bodies.push(request.body); return { kind: 'saved', preset }; });
    }
    const deps = createAccountServerActionDeps({ token, serverId: 'route-preset', serverIdentityId: 'srv_preset', serverHttpBaseUrl: 'http://account.test' });
    const executor = createActionExecutor(deps as Parameters<typeof createActionExecutor>[0]);
    const context = { surface: 'cli', serverId: 'route-preset', authority: 'present_user', bypassApprovals: true } as const;
    expect(await executor.execute('machines.presets.list', { homeId: 'srv_preset' }, context))
      .toEqual({ ok: true, result: { kind: 'listed', presets: [] } });
    expect(await executor.execute('machines.presets.update', { homeId: 'srv_preset', id: 'preset-a', expectedRevision: 2, patch }, context))
      .toEqual({ ok: true, result: { kind: 'conflict', currentRevision: 3 } });
    expect(await executor.execute('machines.presets.get', { homeId: 'srv_preset', id: 'preset-a' }, context))
      .toEqual({ ok: true, result: { kind: 'refused', code: 'preset_not_found' } });
    presetAvailable = true;
    const { revision: _revision, ...create } = preset;
    expect(await executor.execute('machines.presets.create', create, context)).toMatchObject({ ok: true, result: { kind: 'saved', preset } });
    expect(await executor.execute('machines.presets.archive', { homeId: 'srv_preset', id: 'preset-a', expectedRevision: 1 }, context))
      .toEqual({ ok: true, result: { kind: 'refused', code: 'permission_denied' } });
    expect(await executor.execute('machines.presets.restore', { homeId: 'srv_preset', id: 'preset-a', expectedRevision: 1 }, context))
      .toMatchObject({ ok: true, result: { kind: 'saved', preset } });
    expect(await executor.execute('machines.presets.list', { homeId: 'route-preset' }, context))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(bodies).toEqual([{ homeId: 'srv_preset' }, { homeId: 'srv_preset', id: 'preset-a', expectedRevision: 2, patch },
      create, { homeId: 'srv_preset', id: 'preset-a', expectedRevision: 1 }, { homeId: 'srv_preset', id: 'preset-a', expectedRevision: 1 }]);
    additiveList = true;
    expect(await executor.execute('machines.presets.list', { homeId: 'srv_preset' }, context))
      .toEqual({ ok: true, result: { kind: 'listed', presets: [preset] } });
  });

  it('opens admitted Team and own E2EE presets through CLI custody while keeping other Accounts\' presets sealed', async () => {
    const homeId = 'srv_preset';
    const createAccount = async (accountId: string, marker: number) => {
      const token = 'fixture.' + Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url') + '.signature';
      const machineKey = new Uint8Array(32).fill(marker);
      const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
      const credentials = { token, encryption: { type: 'dataKey', machineKey, publicKey,
        contentRoot: new Uint8Array(32).fill(marker + 10) } } satisfies Credentials;
      const currentness = await createAccountSealCurrentnessFixture(credentials, homeId);
      const recipient = SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
        account: { kind: 'account', accountId, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
        readiness: { status: 'available', contentPublicKey: encodeBase64(publicKey, 'base64'),
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) },
        recipientEd25519Pk: currentness.recipientEd25519Pk, signedXWingRecipient: currentness.signedXWingRecipient,
        envelopeStatus: 'missing',
      });
      return { accountId, credentials, currentness, recipient };
    };
    const [owner, other] = await Promise.all([createAccount('owner', 41), createAccount('other', 42)]);
    const content = { v: 1 as const, name: 'Private GPU box',
      launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'gpu', choices: { cores: 8 } },
      setup: { secretRefs: { v: 1 as const, bindings: { GH_TOKEN: { ref: 'personal-gh-token' } } } } };
    const sealedPreset = async (id: string, author: typeof owner, census: (typeof owner.recipient)[]) => {
      const sealed = await sealManagedMachinePresetContentV1({ presetId: id, mode: 'e2ee', content, homeId,
        actor: { accountId: author.accountId, readXWingPublicKey: () => readOwnAccountXWingPublicKey(author.credentials) },
        ...(census.length > 1 ? { teamId: 'team' } : {}),
        recipientCensus: census, randomBytes: length => new Uint8Array(length).fill(43) });
      return { id, homeId, owner: { kind: 'account', accountId: author.accountId },
        contentEncryptionMode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
        controller: { machineId: 'host-a', installationId: 'installation-a' } };
    };
    const own = { ...await sealedPreset('own-preset', owner, [owner.recipient]), revision: 1 };
    // The requester has a recipient envelope, but ownership still governs the ordinary Account preset read.
    const foreign = { ...await sealedPreset('foreign-preset', other, [other.recipient, owner.recipient]), revision: 1 };
    const team = { ...await sealedPreset('team-preset', other, [other.recipient, owner.recipient]), revision: 1,
      owner: { kind: 'team', teamId: 'team' } };
    const createTeamPreset = ManagedMachinePresetCreateInputV1Schema.parse({
      ...await sealedPreset('new-team-preset', owner, [owner.recipient, other.recipient]),
      owner: team.owner, configurationRevision: 0, setupRevision: 0,
    });
    const retained = ManagedGetOutputV1Schema.parse({
      machine: { id: 'retained-machine', homeId: team.homeId, custodianAccountId: 'other',
        preset: { id: team.id, revision: team.revision, contentEncryptionMode: 'e2ee' },
        controller: team.controller, allocation: 'unsubmitted', creationState: 'active',
        desired: 'start', desiredWhen: 'now', intentRevision: 0,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
      presetContent: projectAdmittedManagedMachinePresetForRecipientV1({ ...team, recipientAccountId: 'owner' }),
    });
    app.get('/v1/account/encryption/currentness', async () => owner.currentness);
    const presets = [own, foreign, team];
    app.post('/v1/machines/presets/get', async request => ({ kind: 'found',
      preset: presets.find(preset => preset.id === (request.body as { id: string }).id) }));
    app.post('/v1/machines/presets/list', async () => ({ kind: 'listed', presets }));
    app.post('/v1/machines/presets/create', async request => {
      const submitted = ManagedMachinePresetCreateInputV1Schema.parse(request.body);
      expect(submitted).toEqual(createTeamPreset);
      expect(presets.map(preset => preset.id)).not.toContain(submitted.id);
      return { kind: 'saved', preset: { ...submitted, revision: 0 },
        skippedRecipientAccountIds: ['waiting-team-member'] };
    });
    app.post(managedMachineActionEndpointPathV1('machines.managed.get'), async () => retained);
    const deps = createAccountServerActionDeps({ token: owner.credentials.token, serverId: 'route-preset', serverIdentityId: homeId,
      serverHttpBaseUrl: 'http://account.test', credentials: owner.credentials });
    const executor = createActionExecutor(deps as Parameters<typeof createActionExecutor>[0]);
    const context = { surface: 'cli', serverId: 'route-preset', authority: 'present_user', bypassApprovals: true } as const;

    const ownRead = await executor.execute('machines.presets.get', { homeId: 'srv_preset', id: own.id }, context);
    expect(ownRead).toMatchObject({ ok: true, result: { kind: 'found', preset: { id: own.id, content: own.content },
      opened: { kind: 'opened', presetId: own.id, content: { name: 'Private GPU box', launch: content.launch,
        setup: { secretRefs: { v: 1, bindings: { GH_TOKEN: { ref: 'personal-gh-token' } } } } } } } });
    expect(await executor.execute('machines.presets.get', { homeId: 'srv_preset', id: foreign.id }, context))
      .toMatchObject({ ok: true, result: { kind: 'found', opened: { kind: 'unavailable', presetId: foreign.id, code: 'permission_denied' } } });
    const openedTeam = { kind: 'opened', presetId: team.id, content };
    expect(await executor.execute('machines.presets.get', { homeId: 'srv_preset', id: team.id }, context))
      .toMatchObject({ ok: true, result: { kind: 'found', opened: openedTeam } });
    const listed = await executor.execute('machines.presets.list', { homeId: 'srv_preset' }, context);
    expect(listed).toMatchObject({ ok: true, result: { kind: 'listed', opened: [
      { kind: 'opened', presetId: own.id, content: { name: 'Private GPU box' } },
      { kind: 'unavailable', presetId: foreign.id, code: 'permission_denied' },
      openedTeam,
    ] } });
    expect(await executor.execute('machines.managed.get', { homeId: 'srv_preset', managedId: 'retained-machine' }, context))
      .toMatchObject({ ok: true, result: { ...retained, opened: openedTeam } });

    const sessionContext = { ...context, surface: 'agent', authority: 'account_automation',
      actionCaller: { kind: 'session', sessionId: 'source-session', starterDepth: 0, turnDepth: 0 } } as const;
    const savedInput = { homeId: 'srv_preset', id: team.id };
    const retainedInput = { homeId: 'srv_preset', managedId: 'retained-machine' };
    const encryptedSession = { ...sessionContext, sourceSessionEncryptionMode: 'e2ee' } as const;
    expect(await executor.execute('machines.presets.get', savedInput, encryptedSession))
      .toMatchObject({ ok: true, result: { opened: openedTeam } });
    expect(await executor.execute('machines.managed.get', retainedInput, encryptedSession))
      .toMatchObject({ ok: true, result: { opened: openedTeam } });

    const plainSession = { ...sessionContext, sourceSessionEncryptionMode: 'plain' } as const;
    for (const unprotectedSession of [plainSession, sessionContext]) {
      expect(await executor.execute('machines.presets.get', savedInput, unprotectedSession))
        .toEqual({ ok: true, result: { kind: 'found', preset: team } });
      expect(await executor.execute('machines.managed.get', retainedInput, unprotectedSession))
        .toEqual({ ok: true, result: retained });
      expect(await executor.execute('machines.presets.list', { homeId: 'srv_preset' }, unprotectedSession))
        .toEqual({ ok: true, result: { kind: 'listed', presets } });
    }

    for (const { actionId, actionArgs, sealed } of [
      { actionId: 'machines.presets.get', actionArgs: savedInput, sealed: { kind: 'found', preset: team } },
      { actionId: 'machines.managed.get', actionArgs: retainedInput, sealed: retained },
      { actionId: 'machines.presets.list', actionArgs: { homeId: 'srv_preset' }, sealed: { kind: 'listed', presets } },
    ] as const) {
      const exec = await executor.execute(actionId, actionArgs, context);
      if (!exec.ok) throw new Error(exec.error);
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent', sessionId: 'source-session' }, requestedSurface: 'agent',
        approval: { flow: 'deferred', result: 'required' }, actionId, actionArgs, summary: 'Read machine preset',
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: sessionContext.actionCaller,
          serverId: 'route-preset', accountId: 'owner', actionId, requestId: 'preset-read', sessionId: 'source-session' },
        decision: { kind: 'approve', decidedAtMs: 2 } });
      const settled = projectSettledApprovalExecution({ request, actionId, exec, dispatchEffectAttempted: true, executedAtMs: 3 });
      expect(settled.exec).toEqual(exec);
      expect(settled.request.execution?.result).toEqual(sealed);

      // A retained receipt from before the fix can still feed approval replay publication.
      const historical = { ...settled.request, execution: { executedAtMs: 3, ok: true, result: exec.result } };
      const decision = buildApprovalDecisionResult(historical);
      expect(decision).toMatchObject({ ok: true, result: { execution: { result: sealed } } });
      expect(JSON.stringify(decision)).not.toContain(content.name);
      expect(buildActionExecuteResultFromRecordedApprovalExecution(historical)).toMatchObject({ ok: true, result: sealed });
    }

    expect(await executor.execute('machines.presets.create', createTeamPreset, context)).toMatchObject({
      ok: true, result: { kind: 'saved', preset: { ...createTeamPreset, revision: 0 },
        skippedRecipientAccountIds: ['waiting-team-member'] },
    });
  });

  it('keeps an own E2EE preset sealed with a typed failure when the host key is not the Account\'s current key', async () => {
    const hostKey = new Uint8Array(32).fill(51);
    const hostPublicKey = tweetnacl.box.keyPair.fromSecretKey(hostKey).publicKey;
    const sealed = await sealHistoricalPresetFixture({ presetId: 'own-preset', mode: 'e2ee',
      content: { v: 1, name: 'Private', launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1,
        name: 'gpu', choices: {} } },
      recipientCensus: [SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
        account: { kind: 'account', accountId: 'owner', firstName: 'o', lastName: null, username: 'o', avatarUrl: null },
        readiness: { status: 'available', contentPublicKey: encodeBase64(hostPublicKey, 'base64'),
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(hostPublicKey) }, envelopeStatus: 'missing' })],
      randomBytes: length => new Uint8Array(length).fill(52) });
    const preset = { id: 'own-preset', homeId: 'srv_preset', revision: 1, owner: { kind: 'account', accountId: 'owner' },
      contentEncryptionMode: 'e2ee', content: sealed.content, recipients: sealed.recipients,
      controller: { machineId: 'host-a', installationId: 'installation-a' } };
    // The Account rotated its key: the persisted Account mode stays E2EE, but the fingerprint no longer matches.
    app.get('/v1/account/encryption/currentness', async () => AccountEncryptionCurrentnessResponseSchema.parse({
      mode: 'e2ee', version: 2, settingsVersion: 1, signingKeyFingerprint: null, updatedAt: 2,
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
        tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(53)).publicKey) }));
    app.post('/v1/machines/presets/get', async () => ({ kind: 'found', preset }));
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const executor = createActionExecutor(createAccountServerActionDeps({ token, serverId: 'route-preset',
      serverIdentityId: 'srv_preset', serverHttpBaseUrl: 'http://account.test',
      credentials: { token, encryption: { type: 'dataKey', machineKey: hostKey, publicKey: hostPublicKey } },
    }) as Parameters<typeof createActionExecutor>[0]);
    const result = await executor.execute('machines.presets.get', { homeId: 'srv_preset', id: 'own-preset' },
      { surface: 'mcp', serverId: 'route-preset', authority: 'present_user', bypassApprovals: true });
    expect(result).toMatchObject({ ok: true, result: { kind: 'found', preset: { content: sealed.content },
      opened: { kind: 'unavailable', presetId: 'own-preset', code: 'credential_unavailable' } } });
    expect(JSON.stringify(result)).not.toContain('"name":"Private"');
  });

  it('qualifies presets through the existing authenticated feature snapshot when CLI has no pre-resolved Home identity', async () => {
    let requests = 0;
    app.post('/v1/machines/presets/list', async () => { requests++; return { kind: 'listed', presets: [] }; });
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_preset' } } });
    const invocation = { actionId: 'machines.presets.list', input: { homeId: 'srv_preset' }, context: { surface: 'cli', serverId: 'route-preset' } } as const;
    const params = { token: 'interactive', serverId: 'route-preset', serverHttpBaseUrl: 'http://account.test' } as const;
    const authenticated = createAccountServerActionDeps({ ...params, resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'authenticated', features }) });
    await expect(authenticated.machinePresetAction!(invocation)).resolves.toEqual({ kind: 'listed', presets: [] });
    const advisory = createAccountServerActionDeps({ ...params, resolveServerFeaturesSnapshot: async () => ({ status: 'ready', provenance: 'public', features }) });
    await expect(advisory.machinePresetAction!(invocation)).resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    const retired = createAccountServerActionDeps({ ...params, serverIdentityId: 'srv_preset', isCredentialCurrent: () => false });
    await expect(retired.machinePresetAction!(invocation)).resolves.toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
    expect(requests).toBe(1);
  });

  it('withholds a preset read when its captured Account credential retires before the response', async () => {
    let current = true;
    app.post('/v1/machines/presets/list', async () => { current = false; return { kind: 'listed', presets: [] }; });
    const deps = createAccountServerActionDeps({ token: 'interactive', serverId: 'route-preset', serverIdentityId: 'srv_preset',
      serverHttpBaseUrl: 'http://account.test', isCredentialCurrent: () => current });
    await expect(deps.machinePresetAction!({ actionId: 'machines.presets.list', input: { homeId: 'srv_preset' }, context: { surface: 'cli' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
    expect(current).toBe(false);
  });

  it('executes token access updates through the declared Home owner', async () => {
    const requests: unknown[] = [];
    const tokenId = '12345678-1234-4234-8234-123456789abc';
    const label = sealPrivateLabelV1({ mode: 'plain', binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'Edited' });
    const readLabel = projectPrivateLabelForRecipientV1({ stored: label, recipientAccountId: 'account-1' });
    const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: true };
    app.post('/v1/auth/api-tokens/update', async (request) => {
      requests.push(request.body);
      return { apiToken: {
        tokenId, label: readLabel, displayPrefix: 'hap_v1_12345678', createdAt: '2026-09-30T00:00:00Z',
        lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
        grant, parentTokenId: null, activeChildCount: 0, embedConfig: null,
      } };
    });
    const deps = createAccountServerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });
    const executor = createActionExecutor(deps as Parameters<typeof createActionExecutor>[0]);
    const automationContext = { surface: 'cli' as const, authority: 'account_automation' as const };
    expect(await executor.execute('account.apiTokens.update', { tokenId, label, grant }, automationContext))
      .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(requests).toEqual([]);
    const context = { surface: 'cli' as const, authority: 'present_user' as const };
    expect(await executor.execute('account.apiTokens.update', { tokenId, label, grant }, {
      ...context,
      presentUserConfirmation: { actionId: 'account.apiTokens.update' },
    }))
      .toMatchObject({ ok: true, result: { apiToken: { tokenId, label: readLabel, grant } } });
    expect(requests).toEqual([{ tokenId, label, grant }]);
  });

  it('reports that an Account change did not run when the Home needs an app sign-in', async () => {
    const tokenId = '12345678-1234-4234-8234-123456789abc';
    const label = sealPrivateLabelV1({ mode: 'plain', binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'Edited' });
    app.post('/v1/*', async (_request, reply) => reply.code(403).send({ error: 'present_user_required' }));
    const deps = createAccountServerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });
    const context = { surface: 'cli', authority: 'present_user' } as const;
    const refused = { ok: false, errorCode: 'present_user_required', effectAttempted: false };
    expect(await deps.accountSignInsRevokeAction!({ input: { signInId: 'other-device' }, context })).toMatchObject(refused);
    expect(await deps.accountSignInsRevokeLegacyAction!({ input: {}, context })).toMatchObject(refused);
    const signOut = await deps.accountSessionsSignOutEverywhereAction!({ input: {}, context }).catch(parseActionExecuteFailure);
    expect(signOut).toMatchObject(refused);
    expect(await deps.accountApiTokensUpdateAction!({ input: { tokenId, label, grant: API_TOKEN_FULL_GRANT_V1 }, context })).toMatchObject(refused);
  });

  it('rejects a fixed Home endpoint without its matching Home identity', () => {
    const partialFixedHome = { token: 'bound-home-token', serverHttpBaseUrl: 'http://account.test' };
    // @ts-expect-error -- Untyped JavaScript callers can still provide a partial fixed-Home binding.
    expect(() => createAccountServerActionDeps(partialFixedHome)).toThrow('fixed_action_server_target_incomplete');
  });

  it('reads workspace worker preferences through the Action owner for a keyless Account', async () => {
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.post('/v1/projects/execution/config/read', async (request) => {
      expect(request.body).toEqual({ address: { serverId: 'home', refId: 'checkout' } });
      return { status: 'present', revision: 3, content: { t: 'plain', v: {
        enabled: false, unavailable: 'ask', allowAdHoc: true, scriptOverrides: {}, services: {},
      } } };
    });
    const executor = createActionExecutor(createAccountProjectWorkerActionDeps({
      token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test',
    }));
    expect(await executor.execute('projects.worker.preferences.get', { workspace: { serverId: 'home', refId: 'checkout' } }, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: true, result: { status: 'ready', revision: 3, provenance: 'saved', preference: { allowAdHoc: true } } });
  });

  it('admits portable Home worker preferences without changing private HTTP custody or accepting lost bindings', async () => {
    await withTempDir('worker-preference-portable-home-', async home => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID']);
      const profileId = 'preferences-local-profile';
      const serverId = 'srv_portablePreferences';
      try {
        scope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: profileId });
        reloadConfiguration();
        const serverUrl = 'https://account.test';
        restore();
        restore = installAxiosFastifyAdapter({ app, origin: serverUrl });
        const profile = { id: profileId, name: 'Preferences', serverUrl, webappUrl: serverUrl,
          createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact' as const,
          homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: serverId,
            canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }) };
        await updateSettings(settings => ({ ...settings, activeServerId: profileId, servers: { [profileId]: profile } }));
        let reads = 0;
        app.get('/v1/account/encryption', async request => {
          expect(request.headers.authorization).toBe('Bearer captured-private-owner');
          return { mode: 'plain', updatedAt: 0 };
        });
        app.get('/v1/account/encryption/currentness', async request => {
          expect(request.headers.authorization).toBe('Bearer captured-private-owner');
          return createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
        });
        app.post('/v1/projects/execution/config/read', async request => {
          reads++;
          expect(request.headers.authorization).toBe('Bearer captured-private-owner');
          expect(request.body).toEqual({ address: { serverId, refId: 'checkout' } });
          return { status: 'present', revision: 3, content: { t: 'plain', v: {
            enabled: false, unavailable: 'ask', allowAdHoc: true, scriptOverrides: {}, services: {},
          } } };
        });
        let credentialCurrent = true;
        const params = { token: 'captured-private-owner', serverIdentityId: serverId,
          credentials: { token: 'captured-private-owner', encryption: null }, serverId: profileId,
          serverHttpBaseUrl: serverUrl, isCredentialCurrent: () => credentialCurrent };
        const deps = createAccountServerActionDeps(params);
        const executor = createActionExecutor({ ...createAccountProjectWorkerActionDeps(params), machinePoolAction: deps.machinePoolAction,
          accountApiTokensListAction: deps.accountApiTokensListAction });
        const poolId = '10000000-0000-4000-8000-000000000005';
        const poolName = { kind: 'available' as const,
          label: projectPrivateLabelForRecipientV1({ recipientAccountId: 'account-1',
            stored: sealPrivateLabelV1({ mode: 'plain', value: 'Private workers',
              binding: { entity: 'machine_pool', field: 'name', id: poolId } }) }) };
        let poolReads = 0;
        app.post('/v1/machines/pools/get', async request => {
          poolReads++;
          expect(request.headers.authorization).toBe('Bearer captured-private-owner');
          expect(request.body).toEqual({ poolId });
          return { pool: { id: poolId, name: poolName, description: null, revision: 1, createdAt: 1, updatedAt: 1,
            members: [] }, availability: { state: 'known', connectedCount: 0, enabledCount: 0 } };
        });
        let tokenListReads = 0;
        app.post('/v1/auth/api-tokens/list', async request => {
          tokenListReads++;
          expect(request.headers.authorization).toBe('Bearer captured-private-owner');
          return { tokens: [] };
        });
        const read = (homeId = serverId) => executor.execute('projects.worker.preferences.get',
          { workspace: { serverId: homeId, refId: 'checkout' } }, { surface: 'cli', serverId: homeId });
        expect(await read()).toMatchObject({ ok: true, result: { status: 'ready', revision: 3,
          provenance: 'saved', preference: { allowAdHoc: true } } });
        const poolResult = await executor.execute('machines.pools.get', { poolId }, { surface: 'cli', serverId });
        expect.soft(poolResult, JSON.stringify(poolResult))
          .toMatchObject({ ok: true, result: { pool: { id: poolId, name: 'Private workers' } } });
        const tokenListResult = await executor.execute('account.apiTokens.list', {}, { surface: 'cli', serverId });
        expect.soft(tokenListResult, JSON.stringify(tokenListResult)).toMatchObject({ ok: true, result: { tokens: [] } });
        const unsigned = await deps.machinePoolAction!({ actionId: 'machines.pools.get', input: { poolId }, context: {
          surface: 'api', serverId, authority: 'account_automation', externalActionTarget: { kind: 'machine', machineId: 'worker' },
          externalActionExecutionAuthorization: { v: 1, token: 'proof-without-machine-signing-key', binding: { custodianAccountId: 'other-requester', installationId: 'installation-1',
            serverIdentityId: serverId, accountId: 'other-requester', principalId: 'principal', credentialId: 'credential',
            grant: API_TOKEN_FULL_GRANT_V1, machineId: 'worker', actionId: 'machines.pools.get', requestId: 'signed-pool',
            requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'worker' },
          } },
        } });
        expect.soft(unsigned, JSON.stringify(unsigned)).toMatchObject({ ok: false, errorCode: 'action_failed',
          requestId: 'signed-pool', effectAttempted: false, details: { authorizationRefusalReason: 'signing_key_missing' } });
        for (const scenario of ['wrong', 'ambiguous', 'retired'] as const) {
          await updateSettings((settings): typeof settings => ({ ...settings, servers: scenario === 'wrong' ? { [profileId]: profile }
            : scenario === 'ambiguous' ? { [profileId]: profile, duplicate: { ...profile, id: 'duplicate' } }
              : { [profileId]: { ...profile, homeConnectionDescriptor: undefined } } }));
          expect(await read(scenario === 'wrong' ? 'srv_otherPreferences' : serverId))
            .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
          expect(await executor.execute('machines.pools.get', { poolId },
            { surface: 'cli', serverId: scenario === 'wrong' ? 'srv_otherPreferences' : serverId }))
            .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
        }
        await updateSettings(settings => ({ ...settings, servers: { [profileId]: profile } }));
        credentialCurrent = false;
        expect(await read()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        expect(reads).toBe(1);
        expect(poolReads).toBe(1);
        expect(tokenListReads).toBe(1);
      } finally { scope.restore(); reloadConfiguration(); }
    });
  });

  // This executor has no Automation matching, and a change says so.
  const automationNotices = [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }];

  it('does not claim worker effect custody when Account-mode preflight retires before mutation', async () => {
    const controller = new AbortController();
    let effectIssued = false;
    let rowReads = 0;
    let mutations = 0;
    app.get('/v1/account/encryption/currentness', async () => {
      controller.abort();
      return createAccountEncryptionCurrentnessFixture();
    });
    app.post('/v1/projects/execution/config/read', async () => {
      rowReads++;
      return { status: 'absent' };
    });
    app.post('/v1/projects/execution/config/mutate', async () => {
      mutations++;
      return { status: 'updated', revision: 1, cursor: 1 };
    });
    const executor = createWorkerPreferenceCustodyExecutor({
      token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test',
      onRequestIssued: () => { effectIssued = true; },
    });
    const outcome = await executor.execute('projects.worker.preferences.set', {
      workspace: { serverId: 'home', refId: 'checkout' }, expectedRevision: 'absent', expected: { kind: 'absent' },
      next: { enabled: false, unavailable: 'ask', allowAdHoc: true, scriptOverrides: {} },
    }, { surface: 'cli', serverId: 'home', signal: controller.signal,
      presentUserConfirmation: { actionId: 'projects.worker.preferences.set' } });
    expect(outcome).toEqual({ ok: true, result: { status: 'unavailable' }, automationNotices });
    expect(controller.signal.aborted).toBe(true);
    expect(effectIssued).toBe(false);
    expect(rowReads).toBe(0);
    expect(mutations).toBe(0);
  });

  it.each(['confirmed', 'malformed'] as const)('retains issued worker preference custody after credential retirement with a %s acknowledgement', async (acknowledgement) => {
    const workspace = { serverId: 'home', refId: 'checkout' };
    const next = { enabled: false as const, unavailable: 'ask' as const, allowAdHoc: true, scriptOverrides: {} };
    let current = true;
    let effectIssued = false;
    let rowReads = 0;
    let mutations = 0;
    app.get('/v1/account/encryption/currentness', async () => {
      expect(effectIssued).toBe(false);
      return createAccountEncryptionCurrentnessFixture();
    });
    app.post('/v1/projects/execution/config/read', async (request) => {
      expect(current).toBe(true);
      expect(effectIssued).toBe(false);
      expect(request.body).toEqual({ address: workspace });
      rowReads++;
      return { status: 'absent' };
    });
    app.post('/v1/projects/execution/config/mutate', async (request) => {
      expect(current).toBe(true);
      expect(effectIssued).toBe(true);
      expect(request.body).toEqual({ address: workspace, expectedRevision: 'absent',
        content: { t: 'plain', v: { ...next, services: {} } } });
      mutations++;
      // The HTTP boundary retires this invocation's credential after accepting its exact write.
      current = false;
      return acknowledgement === 'confirmed' ? { status: 'updated', revision: 1, cursor: 1 }
        : { status: 'possibly_updated' };
    });
    const executor = createWorkerPreferenceCustodyExecutor({
      token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test',
      isCredentialCurrent: () => current, onRequestIssued: () => { effectIssued = true; },
    });
    const outcome = await executor.execute('projects.worker.preferences.set', {
      workspace, expectedRevision: 'absent', expected: { kind: 'absent' }, next,
    }, { surface: 'cli', serverId: 'home',
      presentUserConfirmation: { actionId: 'projects.worker.preferences.set' } });
    expect(outcome).toEqual({ ok: true, result: acknowledgement === 'confirmed'
      ? { status: 'applied', preference: next, provenance: 'saved', revision: 1 }
      : { status: 'outcomeUnknown' }, automationNotices });
    expect(effectIssued).toBe(true);
    expect(current).toBe(false);
    expect(rowReads).toBe(1);
    expect(mutations).toBe(1);
  });

  it('carries the Home refusal for a worker preference read without requesting the preference row', async () => {
    const workspace = { serverId: 'home', refId: 'checkout' };
    let currentnessStatus = 403;
    let preferenceReads = 0;
    app.get('/v1/account/encryption/currentness', async (_request, reply) => reply.code(currentnessStatus)
      .send(currentnessStatus === 403 ? { error: 'present_user_required' } : {}));
    app.post('/v1/projects/execution/config/read', async () => {
      preferenceReads++;
      return { status: 'absent' };
    });
    const executor = createActionExecutor(createAccountProjectWorkerActionDeps({
      token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test',
    }));
    const read = () => executor.execute('projects.worker.preferences.get', { workspace }, { surface: 'cli', serverId: 'home' });

    await expect(read()).resolves.toMatchObject({ ok: false, errorCode: 'present_user_required', effectAttempted: false });
    currentnessStatus = 503;
    await expect(read()).resolves.toMatchObject({ ok: true, result: { status: 'unavailable' } });
    expect(preferenceReads).toBe(0);
  });

  it('saves a service through the real Account Action HTTP path while preserving finite and other service preferences', async () => {
    const workspace = { serverId: 'home', refId: 'checkout' };
    const placement = { runsOn: { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: 'worker-a' } }, unavailable: 'fail' as const };
    const prior = { enabled: false, unavailable: 'ask', allowAdHoc: true, scriptOverrides: {},
      services: { api: { runsOn: { kind: 'primary' }, unavailable: 'primary' } } };
    let content: unknown = { t: 'plain', v: prior };
    let revision = 3;
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    app.post('/v1/projects/execution/config/read', async (request) => {
      expect(request.body).toEqual({ address: workspace });
      return { status: 'present', revision, content };
    });
    app.post('/v1/projects/execution/config/mutate', async (request) => {
      const body = request.body as { address: unknown; expectedRevision: number; content: unknown };
      expect(body.address).toEqual(workspace);
      expect(body.expectedRevision).toBe(3);
      content = body.content;
      return { status: 'updated', revision: ++revision, cursor: 1 };
    });
    const executor = createActionExecutor(createAccountProjectWorkerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' }));
    const result = await executor.execute('projects.service.placement.set', { workspace, serviceName: 'web', expectedRevision: 2,
      expected: { kind: 'absent' }, value: placement }, { surface: 'cli', serverId: 'home', authority: 'present_user',
      presentUserConfirmation: { actionId: 'projects.service.placement.set' } });
    expect(result).toMatchObject({ ok: true, result: { status: 'applied', placement, revision: 4 } });
    expect(content).toEqual({ t: 'plain', v: { ...prior, services: { ...prior.services, web: placement } } });
    expect(await executor.execute('projects.service.placement.get', { workspace, serviceName: 'web' }, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: true, result: { status: 'ready', placement, revision: 4, provenance: 'saved' } });
  });

  it.each(['ordinary', 'bind_child_source', 'bind_child_worker'] as const)('reads actual declared service custody through physical endpoints and logical namespaces (%s)', async kind => {
    const homeId = kind === 'ordinary' ? 'home' : 'srv_service_bind';
    const sourceParent = { id: 'checkout', serverId: homeId, machineId: 'source', rootPath: '/source', createdAtMs: 1 };
    const workerParent = { ...sourceParent, id: 'copy', machineId: 'worker', rootPath: '/worker' };
    const child = { ...sourceParent, id: 'child', machineId: 'child-machine', rootPath: '/work/custom' };
    const source = kind === 'bind_child_source' ? child : sourceParent;
    const worker = kind === 'bind_child_worker' ? child : workerParent;
    const parent = kind === 'bind_child_worker' ? workerParent : sourceParent;
    const unrelated = { ...sourceParent, id: 'unrelated', machineId: 'elsewhere', rootPath: '/unrelated' };
    const observation = { nativeResourceId: 'native-child', user: 'coder', workspaceFolder: child.rootPath,
      storage: { kind: 'bind' as const, hostPath: parent.rootPath, childPath: child.rootPath } };
    const projection = { relation: { managedMachineId: 'managed-child', managedMachineKind: 'devcontainer' as const,
      parentMachineId: parent.machineId }, observation };
    const managedMachine = { id: 'managed-child', homeId, custodianAccountId: 'owner',
      controller: { machineId: parent.machineId, installationId: `${parent.machineId}-installation` },
      launch: { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1, name: 'Child', choices: {} },
      resource: { contributionRef: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1,
        value: {}, devcontainerObservation: observation }, allocation: 'bound', creationState: 'active', enrolledMachineId: child.machineId,
      desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    } satisfies ManagedMachineV1;
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const graph = { relationships: [{ v: 1, relationshipId: 'linked', controllerMachineId: source.machineId,
      alphaWorkspaceRefId: source.id, betaWorkspaceRefId: worker.id, mode: 'keep_synced', enabled: false,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1 }] };
    let graphRevision = 1;
    app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
    let machineReadFails = false;
    app.get('/v1/machines', async () => [sourceParent, workerParent, ...(kind === 'ordinary' ? [] : [child]), unrelated]
      .map(ref => ({ id: ref.machineId, active: true, revokedAt: null, replacedByMachineId: null,
        devcontainerChild: ref.machineId === child.machineId ? projection : null })));
    app.get('/v1/machines/:id', async (request, reply) => {
      if (machineReadFails) return reply.code(503).send({ error: 'unavailable' });
      const id = (request.params as { id: string }).id;
      return { machine: { id, active: true, installationId: `${id}-installation`, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        devcontainerChild: kind !== 'ordinary' && id === child.machineId ? projection : null,
        metadataVersion: 1, daemonStateVersion: 0, daemonState: null,
        metadata: encodePlainMachineStoredContent({ host: id, platform: 'linux', homeDir: '/home/coder', username: 'coder',
          happyCliVersion: 'test', happyHomeDir: '/home/coder/.happier', ...(id === child.machineId ? { devcontainerChild: projection } : {}) }) } };
    });
    if (kind !== 'ordinary') {
      app.post('/v1/machines/managed/actions/get', async () => managedMachine);
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: homeId } } }), { status: 200 }));
    }
    app.post('/v1/projects/execution/config/read', async () => ({ status: 'absent' }));
    const projectReads: unknown[] = [];
    app.post('/v1/account/project-rows/list', async request => {
      projectReads.push(request.body);
      return projectAccountRowsReadHttpResponse([
      ...[sourceParent, workerParent, ...(kind === 'ordinary' ? [] : [child]), unrelated].map(value => { const key = { kind: 'workspace-ref', serverId: homeId, id: value.id };
        return { key, revision: 1, content: { t: 'plain', v: { key, value } } }; }),
      { key: { kind: 'relationship-graph' }, revision: graphRevision, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: graph } } },
      ...Array.from({ length: 1024 }, (_, index) => {
        const key = { kind: 'project-organization', serverId: homeId, projectKey: `unrelated-${index}` };
        return { key, revision: 0, content: { t: 'plain', v: { key, value: {} } } };
      }),
    ], '/list', request.body).data;
    });
    const target = { id: 'actual', source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: 'instance' },
      machineId: worker.machineId, workspaceId: worker.id, workspace: { serverId: homeId, workspaceId: worker.id, machineId: worker.machineId, rootPath: worker.rootPath },
      cwd: worker.rootPath, declaration: { workspaceRefId: worker.id, selection: { kind: 'manifest', name: 'web' } },
      serviceState: 'running', readiness: 'not_reported', title: 'web', state: 'available', confidence: 'high', actions: ['manage'] };
    let failWorker = false;
    let reprojectRows = false;
    let sourceAlsoRunning = false;
    let workerRunning = true;
    // This replaces only the remote Machine RPC transport. Account rows, topology, strict
    // binding validation, desired-row codec and the Action front door remain real.
    const remote = vi.spyOn(machineRpcTransport, 'callExactMachineRpc').mockImplementation(async request => {
      if (![sourceParent.machineId, workerParent.machineId, ...(kind === 'ordinary' ? [] : [child.machineId])].includes(request.machineId)) throw new Error('Unrelated Machine census');
      const ref = [sourceParent, workerParent, child].find(value => value.machineId === request.machineId)!;
      expect(request.request).toEqual({ machineId: request.machineId, scope: 'workspace',
        workspaceRoot: ref.rootPath, projection: 'managed_bindings' });
      if (failWorker && request.machineId === worker.machineId) throw new Error('Worker is offline');
      if (reprojectRows) {
        reprojectRows = false;
        const before = getActiveProjectAccountRowsSnapshot();
        const after = await runWithServerHttpBaseUrl('https://account.test', () =>
          readProjectAccountRows({ credentials: { token: 'interactive', encryption: null }, serverId: homeId, publication: 'installed' }));
        expect(after.scopeKey).toBe(before?.scopeKey);
        expect(after.workspaceRefs).toEqual(before?.workspaceRefs);
        expect(after.relationships).toEqual(before?.relationships);
      }
      return { protocolVersion: 1, snapshot: { v: 1, machineId: request.machineId, updatedAt: 1,
        targets: request.machineId === worker.machineId ? workerRunning ? [target] : [] : sourceAlsoRunning && request.machineId === source.machineId ? [{ ...target, machineId: source.machineId,
          workspaceId: source.id, workspace: { serverId: homeId, workspaceId: source.id, machineId: source.machineId, rootPath: source.rootPath },
          cwd: source.rootPath, declaration: { workspaceRefId: source.id, selection: { kind: 'manifest', name: 'web' } } }] : [] } };
    });
    const restoreTestAdapter = installAxiosFastifyAdapter({ app, origin: 'https://account.test' });
    const executor = createActionExecutor(createAccountProjectWorkerActionDeps({ token: 'interactive', serverId: homeId, serverHttpBaseUrl: 'https://account.test' }));
    const get = () => executor.execute('projects.service.placement.get', { workspace: { serverId: homeId, refId: source.id }, serviceName: 'web' },
      { surface: 'cli', serverId: homeId });
    try {
      await runWithServerHttpBaseUrl('https://account.test', () => readProjectAccountRows({
        credentials: { token: 'interactive', encryption: null }, serverId: homeId, publication: 'installed',
      }));
      projectReads.length = 0;
      expect(await get()).toMatchObject({ ok: true, result: { status: 'ready', provenance: 'default', placement: { runsOn: { kind: 'primary' } },
        actual: { status: 'present', target } } });
      expect(projectReads).toEqual([{ kinds: ['workspace-ref', 'relationship-graph'] }]);
      reprojectRows = true;
      expect(await get()).toMatchObject({ ok: true, result: { actual: { status: 'present', target } } });
      machineReadFails = true;
      expect(await get()).toMatchObject({ ok: true, result: { actual: { status: 'unavailable', reasonCode: 'observation_unavailable' } } });
      machineReadFails = false;
      sourceAlsoRunning = true;
      expect(await get()).toMatchObject({ ok: true, result: { actual: { status: 'ambiguous', targets: expect.arrayContaining([target]) } } });
      failWorker = true;
      expect(await get()).toMatchObject({ ok: true, result: { actual: { status: 'present', target: { machineId: source.machineId } } } });
      failWorker = false;
      sourceAlsoRunning = false;
      workerRunning = false;
      expect(await get()).toMatchObject({ ok: true, result: { actual: { status: 'absent' } } });
      graph.relationships[0]!.betaWorkspaceRefId = 'missing-copy';
      graphRevision++;
      expect(await get()).toMatchObject({ ok: true, result: { actual: { status: 'unavailable' } } });
    } finally { remote.mockRestore(); restoreTestAdapter(); }
  });

  it('reads actual native declaration custody on a linked copy using the original source identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'service-placement-native-'));
    const source = { id: 'native-source', serverId: 'home', machineId: 'source', rootPath: join(root, 'source'), createdAtMs: 1 };
    const worker = { ...source, id: 'native-copy', machineId: 'worker', rootPath: join(root, 'copy') };
    let restoreRemote = () => {};
    try {
      for (const ref of [source, worker]) {
        await mkdir(ref.rootPath);
        await writeFile(join(ref.rootPath, 'package.json'), JSON.stringify({ name: 'native-service', scripts: { dev: 'package-owned server' } }));
      }
      const declarations = (await discoverLocalServiceRunTargets({ roots: [], acceptedWorkspaceRefs: [source, worker] })).targets;
      const sourceTarget = declarations.find(target => 'declaration' in target && target.workspaceId === source.id);
      const workerTarget = declarations.find(target => 'declaration' in target && target.workspaceId === worker.id);
      if (!sourceTarget || !workerTarget || !('declaration' in sourceTarget) || !('declaration' in workerTarget)) throw new Error('Expected native declarations');
      expect(workerTarget.id).not.toBe(sourceTarget.id);
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const relationships = [{ v: 1, relationshipId: 'native-linked', controllerMachineId: source.machineId,
        alphaWorkspaceRefId: source.id, betaWorkspaceRefId: worker.id, mode: 'keep_synced', enabled: false,
        contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1 }];
      app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
      app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
      app.get('/v1/machines', async () => [source, worker].map(ref => ({ id: ref.machineId,
        active: true, revokedAt: null, replacedByMachineId: null })));
      app.get('/v1/machines/:id', async request => {
        const id = (request.params as { id: string }).id;
        return { machine: { id, active: true, installationId: `${id}-installation`, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          metadataVersion: 1, daemonStateVersion: 0, daemonState: null,
          metadata: encodePlainMachineStoredContent({ host: id, platform: 'linux', homeDir: '/home/coder', username: 'coder',
            happyCliVersion: 'test', happyHomeDir: '/home/coder/.happier' }) } };
      });
      app.post('/v1/projects/execution/config/read', async () => ({ status: 'absent' }));
      app.post('/v1/account/project-rows/list', async () => ({ status: 'listed', coverage: 'complete', rows: [
        ...[source, worker].map(value => { const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
          return { key, revision: 1, content: { t: 'plain', v: { key, value } } }; }),
        { key: { kind: 'relationship-graph' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships } } } },
      ] }));
      const target = { id: workerTarget.id, cwd: workerTarget.cwd, title: workerTarget.title,
        workspaceId: workerTarget.workspaceId, workspace: workerTarget.workspace, declaration: workerTarget.declaration,
        source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: 'native-instance' },
        machineId: worker.machineId, serviceState: 'running', readiness: 'not_reported', state: 'available', confidence: 'high', actions: ['manage'] };
      // Only the remote native owner transport is replaced; declaration discovery and identity are real.
      const remote = vi.spyOn(machineRpcTransport, 'callExactMachineRpc').mockImplementation(async request => ({ protocolVersion: 1,
        snapshot: { v: 1, machineId: request.machineId, updatedAt: 1, targets: request.machineId === worker.machineId ? [target] : [] } }));
      restoreRemote = () => remote.mockRestore();
      const executor = createActionExecutor(createAccountProjectWorkerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' }));
      expect(await executor.execute('projects.service.placement.get', { workspace: { serverId: 'home', refId: source.id }, serviceName: sourceTarget.id },
        { surface: 'cli', serverId: 'home' })).toMatchObject({ ok: true, result: { actual: { status: 'present', target: { id: workerTarget.id } } } });
    } finally { restoreRemote(); await rm(root, { recursive: true, force: true }); }
  });

  it('uses the one current list route with an empty body and no projection query', async () => {
    const requests: unknown[] = [];
    app.post('/v1/auth/api-tokens/list', async (request) => {
      requests.push({ query: request.query, body: request.body });
      return { tokens: [] };
    });
    const deps = createAccountServerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });
    await expect(deps.accountApiTokensListAction!({ input: {}, context: { surface: 'cli' } }))
      .resolves.toEqual({ tokens: [] });
    expect(requests).toEqual([{ query: {}, body: {} }]);
  });

  it('keeps the typed authority denial, drops error-body extras and does not retry listing', async () => {
    let requests = 0;
    app.post('/v1/auth/api-tokens/list', async (_request, reply) => {
      requests++; return reply.code(403).send({ error: 'present_user_required', secret: 'DO_NOT_DISCLOSE' });
    });
    const deps = createAccountServerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });
    const result = await deps.accountApiTokensListAction!({ input: {}, context: { surface: 'cli' } });
    expect(result).toEqual({ ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false });
    expect(JSON.stringify(result)).not.toContain('DO_NOT_DISCLOSE');
    expect(requests).toBe(1);
  });

  it('preserves strict server codes and removes untrusted error bodies', async () => {
    app.post('/v1/auth/api-tokens/revoke', async (_request, reply) => reply.code(403).send({ error: 'present_user_required' }));
    const deps = createAccountServerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });
    await expect(deps.accountApiTokensRevokeAction!({ input: { tokenId: '12345678-1234-4234-8234-123456789abc' }, context: { surface: 'cli' } }))
      .resolves.toEqual({ ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false });
  });

  it('sends the exact revoke request and preserves a typed transaction refusal', async () => {
    const tokenId = '12345678-1234-4234-8234-123456789abc';
    let requests = 0;
    app.post('/v1/auth/api-tokens/revoke', async (request, reply) => {
      requests += 1;
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/v1/auth/api-tokens/revoke');
      expect(request.body).toEqual({ tokenId });
      return reply.code(503).send({ error: 'database_transaction_conflict_exhausted', statusCode: 503 });
    });
    const deps = createAccountServerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });
    await expect(deps.accountApiTokensRevokeAction!({ input: { tokenId }, context: { surface: 'cli' } }))
      .resolves.toEqual({
        ok: false,
        errorCode: 'database_transaction_conflict_exhausted',
        error: 'database_transaction_conflict_exhausted',
      });
    expect(requests).toBe(1);
  });

  it('refuses account management addressed to a different selected Home before sending credentials', async () => {
    let requests = 0;
    app.post('/v1/auth/api-tokens/list', async () => {
      requests += 1;
      return { tokens: [] };
    });
    app.post('/v1/auth/api-tokens/update', async () => { requests += 1; return {}; });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home-a',
      serverHttpBaseUrl: 'http://account.test',
    });

    await expect(deps.accountApiTokensListAction!({
      input: {},
      context: { surface: 'cli', serverId: 'home-b' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'server_target_mismatch',
      error: 'server_target_mismatch',
    });
    await expect(deps.accountApiTokensUpdateAction!({
      input: { tokenId: '12345678-1234-4234-8234-123456789abc', label: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'account_api_token', field: 'label', id: '12345678-1234-4234-8234-123456789abc' }, value: 'Edited' }) },
      context: { surface: 'cli', serverId: 'home-b' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(requests).toBe(0);
  });

  it.each([true, false])('proves an Embed’s changed targets, or refuses and says where to do it (content root here: %s)', async holdsRoot => {
    const { signEmbedSessionRecipientBindingV2, verifyEmbedSessionRecipientBindingV2 } = await import('@happier-dev/protocol/embed/embedSessionRecipientBindingV2');
    const { encodeBase64: encode, getRandomBytes: randomBytes } = await import('./encryption');
    const contentRoot = new Uint8Array(32).fill(51);
    const keys = tweetnacl.box.keyPair();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const tokenId = '12345678-1234-4234-8234-123456789abc';
    const publicKey = encode(new Uint8Array(1216).fill(5), 'base64url');
    const grantFor = (sessionId: string) => ({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [sessionId], machines: [] } });
    const expected = { homeId: 'srv_embed_home', accountId: 'owner', tokenId };
    const proofFor = (sessionId: string) => ({ v: 2 as const, ...expected, recipientPublicKey: publicKey,
      grant: { ...grantFor(sessionId), followsApprovalSettings: true as const }, expiresAt: null, computers: [] });
    const row = (sessionId: string, binding: string) => ({ tokenId, label: { content: { t: 'plain', v: 'Embed' }, recipientEnvelope: null },
      displayPrefix: 'hap_v1_12345678', createdAt: '2026-12-20T12:00:00.000Z', lastUsedAt: null, expiresAt: null, hasEncryptionAccess: true,
      hasUnattendedTeamAccess: false, grant: grantFor(sessionId), parentTokenId: null, activeChildCount: 0,
      embedConfig: { v: 1, ui: { attachments: false }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null },
      embedSessionRecipient: { publicKey, binding } });
    const stored = await signEmbedSessionRecipientBindingV2({ payload: proofFor('before'), contentRoot, randomBytes });
    const proofs: string[] = [];
    app.get('/v1/machines', async () => []);
    app.post('/v1/auth/api-tokens/list', async () => ({ tokens: [row('before', stored)] }));
    app.post('/v1/auth/api-tokens/update', async (request, reply) => {
      const { embedSessionRecipientBinding } = request.body as { embedSessionRecipientBinding?: string };
      if (embedSessionRecipientBinding === undefined) return reply.code(409).send({ error: 'embed_session_binding_required' });
      proofs.push(embedSessionRecipientBinding);
      return { apiToken: row('after', embedSessionRecipientBinding) };
    });
    const deps = createAccountServerActionDeps({ token, serverId: 'home-a', serverIdentityId: 'srv_embed_home', serverHttpBaseUrl: 'http://account.test',
      credentials: { token, encryption: { type: 'dataKey', publicKey: keys.publicKey, machineKey: keys.secretKey, ...(holdsRoot ? { contentRoot } : {}) } } });
    const result = await deps.accountApiTokensUpdateAction!({ input: { tokenId, grant: grantFor('after') }, context: { surface: 'cli', serverId: 'home-a' } });
    if (!holdsRoot) {
      expect(result).toMatchObject({ ok: false, errorCode: 'embed_session_binding_required', error: expect.stringContaining('recovery key') });
      expect(proofs).toEqual([]);
      return;
    }
    expect(result).toMatchObject({ apiToken: { tokenId } });
    expect(proofs).toHaveLength(1);
    expect(await verifyEmbedSessionRecipientBindingV2({ binding: proofs[0], expected, contentRoot })).toEqual(proofFor('after'));
  });

  it("signs a limited token's changed rules with the person's own computers", async () => {
    const { signEmbedSessionRecipientBindingV2, verifyEmbedSessionRecipientBindingV2 } = await import('@happier-dev/protocol/embed/embedSessionRecipientBindingV2');
    const { sealMachineInstallationKeySelfBindingV1 } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { encodeBase64: encode, getRandomBytes } = await import('./encryption');
    const contentRoot = new Uint8Array(32).fill(52);
    const keys = tweetnacl.box.keyPair();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const expected = { homeId: 'srv_limited_home', accountId: 'owner', tokenId: '12345678-1234-4234-8234-123456789abd' };
    const publicKey = encode(new Uint8Array(1216).fill(5), 'base64url');
    const grant = { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['default' as const], targets: { sessions: [], machines: ['laptop'] } };
    const installationXWing = (await createXWingDraft11Recipient(new Uint8Array(32).fill(6))).publicKey;
    const machine = (id: string, root: Uint8Array) => {
      const installationPublicKey = installationKeyPairFixture(new Uint8Array(32).fill(7)).publicKey;
      return { id, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, managedMachineRef: null,
        installationId: `installation-${id}`, installationMlDsa65PublicKey: encode(installationPublicKey, 'base64url'), installationXWingPublicKey: encode(installationXWing, 'base64url'),
        installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ contentRoot: root, randomBytes: getRandomBytes, target: { homeId: expected.homeId,
          accountId: expected.accountId, machineId: id, installationId: `installation-${id}`, installationMlDsa65PublicKey: installationPublicKey, installationXWingPublicKey: installationXWing } }) };
    };
    const row = (binding: string) => ({ tokenId: expected.tokenId, label: { content: { t: 'plain', v: 'Script' }, recipientEnvelope: null },
      displayPrefix: 'hap_v1_12345678', createdAt: '2026-12-20T12:00:00.000Z', lastUsedAt: null, expiresAt: null, hasEncryptionAccess: true,
      hasUnattendedTeamAccess: false, grant, parentTokenId: null, activeChildCount: 0, embedConfig: null, embedSessionRecipient: { publicKey, binding } });
    const stored = await signEmbedSessionRecipientBindingV2({ contentRoot, randomBytes: getRandomBytes, payload: { v: 2, ...expected, recipientPublicKey: publicKey, grant, expiresAt: null, computers: [] } });
    const machines = [machine('laptop', contentRoot), machine('unconfirmed', new Uint8Array(32).fill(53))];
    // The Home's list leaves out the keys. A read of chosen computers carries them.
    app.get('/v1/machines', async () => machines.map(({ id }) => ({ id })));
    app.post('/v1/machines/read-batch', async request => ({ results: (request.body as { machineIds: string[] }).machineIds
      .map(machineId => ({ machineId, status: 'found', machine: machines.find(({ id }) => id === machineId) })) }));
    app.post('/v1/auth/api-tokens/list', async () => ({ tokens: [row(stored)] }));
    const statements: string[] = [];
    app.post('/v1/auth/api-tokens/update', async (request, reply) => {
      const { embedSessionRecipientBinding } = request.body as { embedSessionRecipientBinding?: string };
      if (embedSessionRecipientBinding === undefined) return reply.code(409).send({ error: 'embed_session_binding_required' });
      statements.push(embedSessionRecipientBinding);
      return { apiToken: row(embedSessionRecipientBinding) };
    });
    const deps = createAccountServerActionDeps({ token, serverId: 'home-a', serverIdentityId: expected.homeId, serverHttpBaseUrl: 'http://account.test',
      credentials: { token, encryption: { type: 'dataKey', publicKey: keys.publicKey, machineKey: keys.secretKey, contentRoot } } });
    const changed = { ...grant, targets: null, permissionModes: ['default' as const, 'plan' as const] };
    await expect(deps.accountApiTokensUpdateAction!({ input: { tokenId: expected.tokenId, grant: changed }, context: { surface: 'cli', serverId: 'home-a' } }))
      .resolves.toMatchObject({ apiToken: { tokenId: expected.tokenId } });
    expect(statements).toHaveLength(1);
    expect(await verifyEmbedSessionRecipientBindingV2({ binding: statements[0], expected, contentRoot })).toMatchObject({ grant: changed,
      computers: [{ machineId: 'laptop', installationId: 'installation-laptop', installationXWingPublicKey: encode(installationXWing, 'base64url') }] });
  });

  it.each(['accountApiTokensCreateAction', 'accountApiTokensUpdateAction'] as const)(
    'settles %s cancelled before transport issuance without fabricating uncertainty', async (action) => {
    let requests = 0;
    app.post('/v1/auth/api-tokens/create', async () => {
      requests += 1;
      return { unexpected: true };
    });
    app.post('/v1/auth/api-tokens/update', async () => {
      requests += 1;
      return { unexpected: true };
    });
    const controller = new AbortController();
    controller.abort();
    const deps = createAccountServerActionDeps({
      token: 'interactive',
      serverId: 'home-a',
      serverHttpBaseUrl: 'http://account.test',
    });

    await expect(deps[action]!({
      input: { tokenId: '12345678-1234-4234-8234-123456789abc', label: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'account_api_token', field: 'label', id: '12345678-1234-4234-8234-123456789abc' }, value: 'cancelled' }) },
      context: { surface: 'cli', serverId: 'home-a' },
      signal: controller.signal,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'cancelled',
      error: 'cancelled',
    });
    expect(requests).toBe(0);
  });

  it('settles malformed API-token acknowledgements from each ActionSpec side-effect class', async () => {
    app.post('/v1/auth/api-tokens/create', async () => ({}));
    app.post('/v1/auth/api-tokens/update', async () => ({}));
    app.post('/v1/auth/api-tokens/list', async () => ({}));
    app.post('/v1/auth/api-tokens/revoke', async () => ({}));
    app.post('/v1/auth/api-tokens/revoke-all', async () => ({}));
    const deps = createAccountServerActionDeps({
      token: 'interactive',
      serverId: 'home-a',
      serverHttpBaseUrl: 'http://account.test',
    });
    const context = { surface: 'cli' as const, serverId: 'home-a' };

    await expect(deps.accountApiTokensCreateAction!({
      input: { tokenId: '12345678-1234-4234-8234-123456789abc', label: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'account_api_token', field: 'label', id: '12345678-1234-4234-8234-123456789abc' }, value: 'malformed' }) },
      context,
    })).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'acknowledgement_schema' } });
    await expect(deps.accountApiTokensUpdateAction!({
      input: { tokenId: '12345678-1234-4234-8234-123456789abc', label: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'account_api_token', field: 'label', id: '12345678-1234-4234-8234-123456789abc' }, value: 'malformed' }) },
      context,
    })).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'acknowledgement_schema' } });
    await expect(deps.accountApiTokensRevokeAction!({
      input: { tokenId: '12345678-1234-4234-8234-123456789abc' },
      context,
    })).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'acknowledgement_schema' } });
    await expect(deps.accountApiTokensRevokeAllAction!({
      input: {},
      context,
    })).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'acknowledgement_schema' } });
    await expect(deps.accountApiTokensListAction!({
      input: {},
      context,
    })).rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ code: 'invalid_type', path: ['tokens'], expected: 'array' })]) });
  });

  it('retains outcome uncertainty when a dispatched API-token mutation loses its response through a nested socket reset', async () => {
    const originalAdapter = axios.defaults.adapter;
    let requests = 0;
    axios.defaults.adapter = async () => {
      requests += 1;
      throw Object.assign(new Error('API-token response was lost'), {
        cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      });
    };
    const deps = createAccountServerActionDeps({
      token: 'interactive',
      serverId: 'home-a',
      serverHttpBaseUrl: 'http://account.test',
    });

    try {
      await expect(deps.accountApiTokensCreateAction!({
        input: { tokenId: '12345678-1234-4234-8234-123456789abc', label: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'account_api_token', field: 'label', id: '12345678-1234-4234-8234-123456789abc' }, value: 'lost response' }) },
        context: { surface: 'cli', serverId: 'home-a' },
      })).resolves.toEqual({
        ok: false,
        errorCode: 'outcome_unknown',
        error: 'outcome_unknown',
        details: { category: 'transport_error' },
      });

      axios.defaults.adapter = async () => {
        requests += 1;
        throw Object.assign(new Error('API-token request was refused'), {
          cause: Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }),
        });
      };
      await expect(deps.accountApiTokensCreateAction!({
        input: { tokenId: '22345678-1234-4234-8234-123456789abc', label: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'account_api_token', field: 'label', id: '22345678-1234-4234-8234-123456789abc' }, value: 'refused request' }) },
        context: { surface: 'cli', serverId: 'home-a' },
      })).resolves.toEqual({
        ok: false,
        errorCode: 'server_unreachable',
        error: 'server_unreachable',
      });
      expect(requests).toBe(2);
    } finally {
      axios.defaults.adapter = originalAdapter;
    }
  });

  it('surfaces ambiguous sign-out response loss without widening the signed-out result contract', async () => {
    const originalAdapter = axios.defaults.adapter;
    let requests = 0;
    axios.defaults.adapter = async () => {
      requests += 1;
      throw Object.assign(new Error('sign-out response was lost'), { code: 'ECONNRESET' });
    };
    const deps = createAccountServerActionDeps({
      token: 'interactive',
      serverId: 'home-a',
      serverHttpBaseUrl: 'http://account.test',
    });

    try {
      await expect(deps.accountSessionsSignOutEverywhereAction!({
        input: {},
        context: { surface: 'cli', serverId: 'home-a' },
      })).rejects.toMatchObject({ code: 'outcome_unknown' });
      expect(requests).toBe(1);
    } finally {
      axios.defaults.adapter = originalAdapter;
    }
  });

  it('carries all six Machine Pool intents through the bound Home with natural typed results', async () => {
    app.get('/v1/account/encryption/currentness', async () => AccountEncryptionCurrentnessResponseSchema.parse({
      mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    }));
    const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
    const name = sealPrivateLabelV1({ mode: 'plain', binding: { entity: 'machine_pool', field: 'name', id: poolId }, value: 'Fast pool' });
    const description = sealPrivateLabelV1({ mode: 'plain', binding: { entity: 'machine_pool', field: 'description', id: poolId }, value: 'Home-readable administration' });
    const pool = {
      pool: {
        id: poolId,
        name: { kind: 'available', label: projectPrivateLabelForRecipientV1({ stored: name, recipientAccountId: 'account-1' }) },
        description: { kind: 'available', label: projectPrivateLabelForRecipientV1({ stored: description, recipientAccountId: 'account-1' }) },
        revision: 4,
        createdAt: 1,
        updatedAt: 2,
        members: [{ machineId: 'machine-1', priorityTier: 0, enabled: true, state: 'connected' }],
      },
      availability: { state: 'known', connectedCount: 1, enabledCount: 1 },
    } as const;
    const observed: Array<{ path: string; body: unknown }> = [];
    for (const verb of ['list', 'get', 'create', 'update', 'delete', 'resolve'] as const) {
      app.post(`/v1/machines/pools/${verb}`, async (request) => {
        expect(request.headers.authorization).toBe('Bearer interactive');
        observed.push({ path: request.url, body: request.body });
        if (verb === 'list') return { pools: [pool] };
        if (verb === 'delete') return { poolId, deleted: true };
        if (verb === 'resolve') return { kind: 'resolved', poolId, machineId: 'machine-1', priorityTier: 0 };
        return pool;
      });
    }
    const inputs = {
      'machines.pools.list': {},
      'machines.pools.get': { poolId },
      'machines.pools.create': {
        poolId,
        name,
        description,
        members: [{ machineId: 'machine-1', priorityTier: 0, enabled: true }],
      },
      'machines.pools.update': {
        poolId,
        expectedRevision: 4,
        name,
        description,
        members: [{ machineId: 'machine-1', priorityTier: 0, enabled: true }],
      },
      'machines.pools.delete': { poolId, expectedRevision: 4 },
      'machines.pools.resolve': { poolId, requestKey: 'deliberate-selection-1', localRepositoryMachineIds: ['machine-1'] },
    } as const;
    const deps = createAccountServerActionDeps({
      token: 'interactive',
      serverId: 'home-a',
      serverHttpBaseUrl: 'http://account.test',
    });

    for (const [actionId, actionInput] of Object.entries(inputs)) {
      await expect(deps.machinePoolAction!({
        actionId: actionId as keyof typeof inputs,
        input: actionInput,
        context: { surface: 'cli', authority: 'present_user', serverId: 'home-a' },
      })).resolves.not.toMatchObject({ ok: false });
    }
    await expect(deps.machinePoolAction!({
      actionId: 'machines.pools.create',
      input: inputs['machines.pools.create'],
      context: { surface: 'cli', authority: 'present_user', serverId: 'home-a' },
    })).resolves.not.toMatchObject({ ok: false });
    expect(observed.map(({ path }) => path)).toEqual([
      '/v1/machines/pools/list',
      '/v1/machines/pools/get',
      '/v1/machines/pools/create',
      '/v1/machines/pools/update',
      '/v1/machines/pools/delete',
      '/v1/machines/pools/resolve',
      '/v1/machines/pools/create',
    ]);
    expect(JSON.stringify(observed)).toContain('Home-readable administration');
    expect(observed[5]?.body).toEqual({ poolId, requestKey: 'deliberate-selection-1', localRepositoryMachineIds: ['machine-1'] });
    expect(observed[2]?.body).toEqual(observed[6]?.body);
  });

  it('prepares Agent Pool labels with its admitted requester custody and refuses a different Account', async () => {
    const accountId = 'pool-requester';
    const jwt = (sub: string) => `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.fixture`;
    const serverId = 'home-a';
    const serverIdentityId = 'srv_pool';
    const serverHttpBaseUrl = 'http://account.test';
    const target = { kind: 'machine', machineId: 'worker' } as const;
    const key = installationKeyPairFixture();
    const actionId = 'machines.pools.create';
    const installedToken = jwt('installed-custodian');
    const deps = createAccountServerActionDeps({ token: installedToken, credentials: { token: installedToken, encryption: null },
      serverId, serverIdentityId, serverHttpBaseUrl, externalActionMachineInstallationId: 'installation-1',
      externalActionMachineRequestPrivateKey: key.secretKey });
    const authorize = (sub: string): ExternalActionExecutionAuthorizationV1 => {
      const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'signed-root', binding: {
        accountId, custodianAccountId: 'installed-custodian', serverIdentityId, machineId: target.machineId,
        installationId: 'installation-1', actionId, target, requestId: 'agent-pool-label', requestEnvelopeDigest: 'A'.repeat(43),
        principalId: 'principal', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1,
      } };
      const custody: RequesterAccountActionTransportContext = { authorization, credentials: { token: jwt(sub), encryption: null },
        serverHttpBaseUrl, isCurrent: async () => true, resolveEncryption: async () => null };
      Object.defineProperty(authorization, 'requesterAccountProjection', { value: { [requesterActionContext]: custody } });
      return authorization;
    };
    const prepare = (sub: string) => deps.privateLabelPrepare!({ actionId, owner: { kind: 'account', accountId },
      labels: [{ binding: { entity: 'machine_pool', field: 'name', id: '99d55938-f860-4af8-8023-01fecec86f35' }, value: 'Requester pool' }],
    }, { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: accountId,
      externalActionTarget: target, externalActionExecutionAuthorization: authorize(sub) });
    const reads: string[] = [];
    app.post('/v1/account/encryption/currentness', async request => {
      reads.push(request.url);
      expect(request.headers.authorization).toBeUndefined();
      expect(decodeExternalActionHttpBodyV1(request.body)?.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(actionId);
      return createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
    });
    app.post('/v1/account/private-labels/recipient-census', async request => {
      reads.push(request.url);
      expect(request.headers.authorization).toBeUndefined();
      const framed = decodeExternalActionHttpBodyV1(request.body);
      expect(framed?.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(actionId);
      expect(framed?.body).toEqual({ owner: { kind: 'account', accountId } });
      return { contentEncryptionMode: 'plain', recipients: [] };
    });
    await expect(prepare(accountId)).resolves.toEqual([{ content: { t: 'plain', v: 'Requester pool' }, recipients: [] }]);
    await expect(prepare('someone-else')).rejects.toMatchObject({ ok: false, effectAttempted: false,
      details: { authorizationRefusalReason: 'requester_account_custody_mismatch' } });
    expect(reads).toEqual(['/v1/account/encryption/currentness', '/v1/account/private-labels/recipient-census']);
  });

  it('seals an E2EE Agent Pool label to the requester whose content root differs from the installed Account', async () => {
    const accountId = 'pool-requester';
    const jwt = (sub: string) => `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.fixture`;
    const serverId = 'home-a';
    const serverIdentityId = 'srv_12345678901234567890123456789012';
    const serverHttpBaseUrl = 'http://account.test';
    const target = { kind: 'machine', machineId: 'worker' } as const;
    const actionId = 'machines.pools.create';
    const installed = { type: 'legacy', secret: new Uint8Array(32).fill(41) } as const;
    const requesterSecret = new Uint8Array(32).fill(42);
    const requester = { token: jwt(accountId), encryption: { type: 'legacy', secret: requesterSecret } } as const;
    const installedToken = jwt('installed-custodian');
    const deps = createAccountServerActionDeps({ token: installedToken, credentials: { token: installedToken, encryption: installed },
      serverId, serverIdentityId, serverHttpBaseUrl, externalActionMachineInstallationId: 'installation-1',
      externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey });
    const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'signed-root', binding: {
      accountId, custodianAccountId: 'installed-custodian', serverIdentityId, machineId: target.machineId,
      installationId: 'installation-1', actionId, target, requestId: 'agent-pool-label-e2ee', requestEnvelopeDigest: 'A'.repeat(43),
      principalId: 'principal', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1,
    } };
    const custody: RequesterAccountActionTransportContext = { authorization, credentials: requester,
      serverHttpBaseUrl, isCurrent: async () => true, resolveEncryption: async () => null };
    Object.defineProperty(authorization, 'requesterAccountProjection', { value: { [requesterActionContext]: custody } });
    const currentness = (await createAccountEncryptionCurrentnessRequestFixture(requester)()).data;
    const ownRecipient = await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId, accountSecret: requesterSecret });
    app.post('/v1/account/encryption/currentness', async () => currentness);
    app.post(PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, async () => ({
      contentEncryptionMode: 'e2ee',
      recipients: [{
        account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
        readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
        envelopeStatus: 'missing', ...ownRecipient,
      }],
    }));
    const binding = { entity: 'machine_pool', field: 'name', id: '99d55938-f860-4af8-8023-01fecec86f35' } as const;
    const [stored] = await deps.privateLabelPrepare!({ actionId, owner: { kind: 'account', accountId },
      labels: [{ binding, value: 'Requester pool' }],
    }, { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: accountId,
      externalActionTarget: target, externalActionExecutionAuthorization: authorization });
    expect(JSON.stringify(stored)).not.toContain('Requester pool');
    const label = projectPrivateLabelForRecipientV1({ stored: stored!, recipientAccountId: accountId });
    const open = (encryption: typeof installed | typeof requester.encryption) => createCliPrivateLabelActionOpener({ encryption })(
      { binding, label, readPolicy: { kind: 'team-resource' } }, { surface: 'cli' }).catch(() => null);
    await expect(open(requester.encryption)).resolves.toBe('Requester pool');
    await expect(open(installed)).resolves.toBeNull();
  });

  it('preserves Pool CAS/current data, non-disclosing not-found, and old-Home unsupported errors', async () => {
    const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
    app.post('/v1/machines/pools/update', async (request, reply) => {
      expect(request.headers.authorization).toBe('Bearer interactive');
      expect(request.body).toMatchObject({ poolId, expectedRevision: 1 });
      return reply.code(409).send({
        code: 'pool_changed',
        current: {
          pool: { id: poolId, name: { kind: 'available', label: projectPrivateLabelForRecipientV1({
            stored: sealPrivateLabelV1({ mode: 'plain', binding: { entity: 'machine_pool', field: 'name', id: poolId }, value: 'Current' }),
            recipientAccountId: 'account-1',
          }) }, description: null, revision: 2, createdAt: 1, updatedAt: 2, members: [] },
          availability: { state: 'known', connectedCount: 0, enabledCount: 0 },
        },
      });
    });
    app.post('/v1/machines/pools/get', async (_request, reply) => reply.code(404).send({ code: 'pool_not_found' }));
    app.post('/v1/machines/pools/list', async (_request, reply) => reply.code(404).send({ error: 'route_not_found' }));
    const deps = createAccountServerActionDeps({ token: 'interactive', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });
    await expect(deps.machinePoolAction!({
      actionId: 'machines.pools.update',
      input: { poolId, expectedRevision: 1, name: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'machine_pool', field: 'name', id: poolId }, value: 'Pool' }), members: [] },
      context: { surface: 'cli' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'pool_changed',
      error: 'pool_changed',
      details: expect.objectContaining({ code: 'pool_changed', current: expect.objectContaining({ pool: expect.objectContaining({ revision: 2 }) }) }),
    });
    await expect(deps.machinePoolAction!({
      actionId: 'machines.pools.get', input: { poolId }, context: { surface: 'cli' },
    })).resolves.toEqual({
      ok: false, errorCode: 'pool_not_found', error: 'pool_not_found', details: { code: 'pool_not_found' },
    });
    await expect(deps.machinePoolAction!({
      actionId: 'machines.pools.list', input: {}, context: { surface: 'cli' },
    })).resolves.toEqual({
      ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:machines.pools.list',
    });
  });

  it('refuses a Machine Pool Action addressed to another Home before sending the bound credential', async () => {
    let requests = 0;
    app.post('/v1/machines/pools/list', async () => {
      requests += 1;
      return { pools: [] };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://account.test',
    });

    await expect(deps.machinePoolAction!({
      actionId: 'machines.pools.list',
      input: {},
      context: { surface: 'cli', serverId: 'other-home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'server_target_mismatch',
      error: 'server_target_mismatch',
    });
    expect(requests).toBe(0);
  });

  it('settles Machine Pool transport loss according to the canonical Action side-effect class', async () => {
    const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://account.test',
    });
    const originalAdapter = axios.defaults.adapter;
    let requests = 0;
    axios.defaults.adapter = async () => {
      requests += 1;
      throw Object.assign(new Error('connection reset after Home commit'), { code: 'ECONNRESET' });
    };

    try {
      for (const action of [
        {
          actionId: 'machines.pools.create' as const,
          input: { poolId, name: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'machine_pool', field: 'name', id: poolId }, value: 'Development' }), members: [] },
        },
        {
          actionId: 'machines.pools.delete' as const,
          input: { poolId, expectedRevision: 1 },
        },
      ]) {
        await expect(deps.machinePoolAction!({
          ...action,
          context: { surface: 'cli', serverId: 'home' },
        })).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'transport_error' } });
      }

      await expect(deps.machinePoolAction!({
        actionId: 'machines.pools.list',
        input: {},
        context: { surface: 'cli', serverId: 'home' },
      })).resolves.toEqual({ ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' });

      expect(requests).toBe(3);
    } finally {
      axios.defaults.adapter = originalAdapter;
    }
  });

  it('does not issue a Machine Pool request when cancellation is already observable', async () => {
    const controller = new AbortController();
    controller.abort();
    const originalAdapter = axios.defaults.adapter;
    let requests = 0;
    axios.defaults.adapter = async () => {
      requests += 1;
      throw new Error('pre-cancelled request must not reach the Axios adapter');
    };
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://account.test',
    });

    try {
      await expect(deps.machinePoolAction!({
        actionId: 'machines.pools.delete',
        input: { poolId: '99d55938-f860-4af8-8023-01fecec86f35', expectedRevision: 1 },
        context: { surface: 'cli', serverId: 'home' },
        signal: controller.signal,
      })).resolves.toEqual({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
      expect(requests).toBe(0);
    } finally {
      axios.defaults.adapter = originalAdapter;
    }
  });

  it('settles cancellation after a Machine Pool mutation was issued as an unknown outcome', async () => {
    const controller = new AbortController();
    const originalAdapter = axios.defaults.adapter;
    let requests = 0;
    axios.defaults.adapter = async () => {
      requests += 1;
      controller.abort();
      throw new axios.CanceledError('cancelled after dispatch');
    };
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://account.test',
    });

    try {
      await expect(deps.machinePoolAction!({
        actionId: 'machines.pools.delete',
        input: { poolId: '99d55938-f860-4af8-8023-01fecec86f35', expectedRevision: 1 },
        context: { surface: 'cli', serverId: 'home' },
        signal: controller.signal,
      })).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'transport_error' } });
      expect(requests).toBe(1);
    } finally {
      axios.defaults.adapter = originalAdapter;
    }
  });

  it('treats malformed mutation acknowledgements as ambiguous while malformed reads remain protocol failures', async () => {
    const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
    app.post('/v1/machines/pools/create', async () => ({ malformed: true }));
    app.post('/v1/machines/pools/delete', async () => ({ malformed: true }));
    app.post('/v1/machines/pools/list', async () => ({ malformed: true }));
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://account.test',
    });

    await expect(deps.machinePoolAction!({
      actionId: 'machines.pools.create',
      input: { poolId, name: sealPrivateLabelV1({ mode: 'plain',
        binding: { entity: 'machine_pool', field: 'name', id: poolId }, value: 'Development' }), members: [] },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'acknowledgement_schema' } });
    await expect(deps.machinePoolAction!({
      actionId: 'machines.pools.delete',
      input: { poolId, expectedRevision: 1 },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category: 'acknowledgement_schema' } });
    await expect(deps.machinePoolAction!({
      actionId: 'machines.pools.list',
      input: {},
      context: { surface: 'cli', serverId: 'home' },
    })).rejects.toThrow();
  });

  it('reuses one section identity when an ambiguous create retries the same Action request', async () => {
    const folders = new Map<string, {
      folderId: string; folderKey: string; parentFolderId: null; parentFolderKey: null; sortKey: string | null;
      display: { t: 'plain'; v: { name: string; icon: string | null } }; archivedAt: null; createdAt: number; updatedAt: number;
    }>();
    let writes = 0;
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain', updatedAt: 1 }));
    app.get('/v2/session-organization', async () => ({ snapshot: {
      schemaVersion: 1, version: folders.size, pins: [], folders: [...folders.values()], tags: [],
      folderAssignments: [], tagAssignments: [], orderEntries: [], labels: [],
    } }));
    app.post('/v2/session-organization/folders', async (request, reply) => {
      const parsed = (await import('@happier-dev/protocol')).CreateOrUpdateSessionOrganizationFolderRequestSchema.parse(request.body);
      const folder = {
        folderId: parsed.folderId!, folderKey: parsed.folderKey, parentFolderId: null, parentFolderKey: null,
        sortKey: parsed.sortKey, display: parsed.display as { t: 'plain'; v: { name: string; icon: string | null } },
        archivedAt: null, createdAt: 1, updatedAt: 1,
      };
      folders.set(folder.folderId, folder);
      writes += 1;
      if (writes === 1) return reply.code(503).send({ error: 'database_connection_unavailable' });
      return { folder };
    });
    const executor = createActionExecutor(createAccountServerActionDeps({
      token: 'plain-token', serverId: 'home', serverHttpBaseUrl: 'http://account.test',
    }) as Parameters<typeof createActionExecutor>[0]);
    const context = {
      surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home',
      actionRequestId: 'section-create-attempt-1',
    };

    expect(await executor.execute('session.folders.create', { name: 'Research' }, context))
      .toMatchObject({ ok: false, errorCode: 'database_connection_unavailable' });
    expect(await executor.execute('session.folders.create', { name: 'Research' }, context))
      .toMatchObject({ ok: true, result: { folder: { displayState: { value: { name: 'Research' } } } } });
    expect(writes).toBe(1);
    expect([...folders]).toHaveLength(1);
  });

  it('sets and clears tag assignments through the real batch Action transport without display keys', async () => {
    const { SessionOrganizationBatchRequestV1Schema } = await import('@happier-dev/protocol/sessions/organization/batch');
    const { SetSessionTagAssignmentsResponseSchema } = await import('@happier-dev/protocol/sessions/organization/mutations');
    let tagIds: string[] = [];
    let encryptionReads = 0;
    app.get('/v1/account/encryption/currentness', async () => {
      encryptionReads += 1;
      return createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', updatedAt: 1 });
    });
    app.post('/v2/session-organization/batch', async request => {
      const { sessionIds, op } = SessionOrganizationBatchRequestV1Schema.parse(request.body);
      if (op.kind !== 'tags' || !('tagIds' in op.request)) throw new Error('Unexpected batch op');
      tagIds = op.request.tagIds;
      return { results: sessionIds.map(sessionId => ({ sessionId, ok: true,
        result: SetSessionTagAssignmentsResponseSchema.parse({ sessionId, tagIds }) })) };
    });
    // Only HTTP is substituted by the existing Fastify adapter. Catalog input,
    // Account transport and acknowledgement stay real.
    const executor = createActionExecutor(createAccountServerActionDeps({ token: 'interactive',
      serverId: 'home', serverHttpBaseUrl: 'http://account.test' }) as Parameters<typeof createActionExecutor>[0]);
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home' };
    const assigned = await executor.execute('session.tags.set', { sessionIds: ['session-1'], tagIds: ['tag-1'] }, context);
    expect(tagIds).toEqual(['tag-1']);
    expect(assigned).toEqual({ ok: true, result: { results: [{ sessionId: 'session-1', ok: true, result: { sessionId: 'session-1', tagIds: ['tag-1'] } }] } });
    expect(await executor.execute('session.tags.set', { sessionIds: ['session-1'], tagIds: [] }, context))
      .toEqual({ ok: true, result: { results: [{ sessionId: 'session-1', ok: true, result: { sessionId: 'session-1', tagIds: [] } }] } });
    expect(tagIds).toEqual([]);
    expect(encryptionReads).toBe(0);
  });

  it('materializes section and tag resource displays for the exact E2EE Home and opens listed labels', async () => {
    const machineKey = new Uint8Array(32).fill(37);
    const token = 'selected-home-token';
    const material = { type: 'dataKey' as const, machineKey };
    const credentials = { token, encryption: { type: 'dataKey' as const, machineKey,
      publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey } };
    const display = { t: 'plain' as const, v: { name: 'Research' } };
    const tagDisplay = { t: 'plain' as const, v: { label: 'Research' } };
    const encrypted = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'session_organization_display', material, payload: display.v, randomBytes: tweetnacl.randomBytes,
    }) };
    const folder = { folderId: 'folder-1', folderKey: 'folder-key', parentFolderId: null,
      parentFolderKey: null, sortKey: 'a0', display: encrypted, archivedAt: null, createdAt: 1, updatedAt: 1 };
    const tag = { tagId: 'tag-1', tagKey: 'tag-key', sortKey: null, display: {
      t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'session_organization_display',
        material, payload: tagDisplay.v, randomBytes: tweetnacl.randomBytes }),
    },
      archivedAt: null, createdAt: 1, updatedAt: 1 };
    const stored: unknown[] = [];
    const tagWrites: Array<{ tagId?: string; tagKey: string; sortKey: string | null }> = [];
    const folderWrites: Array<{ folderId?: string; folderKey: string; sortKey: string | null }> = [];
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({
      mode: 'e2ee', updatedAt: 1,
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(credentials.encryption.publicKey),
    }));
    app.post('/v2/session-organization/folders', async (request, reply) => {
      const parsed = (await import('@happier-dev/protocol')).CreateOrUpdateSessionOrganizationFolderRequestSchema.parse(request.body);
      stored.push(parsed.display);
      if (parsed.display?.t !== 'encrypted') return reply.code(409).send({ error: 'session_organization_display_mode_mismatch' });
      folderWrites.push(parsed);
      return { folder: { ...folder, ...parsed, folderId: parsed.folderId ?? folder.folderId } };
    });
    app.post('/v2/session-organization/tags', async (request, reply) => {
      const parsed = (await import('@happier-dev/protocol')).CreateOrUpdateSessionOrganizationTagRequestSchema.parse(request.body);
      stored.push(parsed.display);
      if (parsed.display?.t !== 'encrypted') return reply.code(409).send({ error: 'session_organization_display_mode_mismatch' });
      tagWrites.push(parsed);
      return { tag: { ...tag, tagId: parsed.tagId ?? tag.tagId, tagKey: parsed.tagKey,
        sortKey: parsed.sortKey, display: parsed.display } };
    });
    app.get('/v2/session-organization', async () => ({ snapshot: {
      schemaVersion: 1, version: 1, pins: [], folders: [folder], tags: [tag],
      folderAssignments: [], tagAssignments: [], orderEntries: [], labels: [],
    } }));
    const executor = createActionExecutor(createAccountServerActionDeps({ token, credentials,
      serverId: 'home', serverHttpBaseUrl: 'http://account.test' }) as Parameters<typeof createActionExecutor>[0]);
    const context = { surface: 'mcp' as const, authority: 'account_automation' as const, serverId: 'home' };
    const created = await executor.execute('session.folders.create', { name: 'Research' }, context);
    expect(created.ok ? undefined : created.errorCode).toBeUndefined();
    expect(created).toMatchObject({ ok: true });
    const newFolder = folderWrites[0]!;
    expect(newFolder).toMatchObject({ folderId: expect.any(String), folderKey: newFolder.folderId, sortKey: 'a1' });
    expect(JSON.stringify(newFolder)).not.toContain('Research');
    expect(await executor.execute('session.tags.rename', { tagId: tag.tagId, tagKey: tag.tagKey,
      sortKey: null, display: tagDisplay }, context)).toMatchObject({ ok: true });
    expect(stored.map(envelope => envelope && typeof envelope === 'object' && 'c' in envelope
      ? openAccountScopedBlobCiphertext({ kind: 'session_organization_display', material, ciphertext: String(envelope.c) })?.value
      : null)).toEqual([{ name: 'Research', icon: null }, tagDisplay.v]);
    expect(await executor.execute('session.folders.list', {}, context)).toMatchObject({
      ok: true, result: { folders: [{ folderId: folder.folderId, displayState: { status: 'available', value: { name: 'Research', icon: null } } }] },
    });
    expect(await executor.execute('session.tags.list', {}, context)).toMatchObject({
      ok: true, result: { snapshot: { tags: [{ tagId: tag.tagId, display: tagDisplay }] } },
    });
    expect(await executor.execute('session.tags.create', {
      name: 'Private tag label', tagKey: 'private-cli-key', sortKey: 'private-cli-order',
    }, context)).toMatchObject({ ok: true, result: { tag: { display: { t: 'plain', v: { label: 'Private tag label' } } } } });
    const newTag = tagWrites[1]!;
    expect(newTag.tagId).toBeTruthy();
    expect(newTag).toMatchObject({ tagKey: newTag.tagId, sortKey: null });
    expect(JSON.stringify(newTag)).not.toMatch(/Private tag label|private-cli-key|private-cli-order/);
    expect(await executor.execute('session.tags.create', { name: 'Unused label', tagKey: tag.tagKey }, context))
      .toMatchObject({ ok: true, result: { tag: { tagId: tag.tagId, tagKey: tag.tagKey, display: tagDisplay } } });
    expect(tagWrites).toHaveLength(2);
    const withoutKey = createActionExecutor(createAccountServerActionDeps({ token,
      serverId: 'home', serverHttpBaseUrl: 'http://account.test' }) as Parameters<typeof createActionExecutor>[0]);
    expect(await withoutKey.execute('session.tags.create', { tagKey: 'new-key', sortKey: null, display }, context))
      .toMatchObject({ ok: false, errorCode: 'account_key_unavailable' });
    expect(await withoutKey.execute('session.folders.list', {}, context)).toMatchObject({ ok: true, result: {
      folders: [{ folderId: folder.folderId, displayState: { status: 'locked', reason: 'account_key_unavailable' } }],
    } });
    expect(await withoutKey.execute('session.folders.update', { folderId: folder.folderId, name: 'Changed' }, context))
      .toMatchObject({ ok: false, errorCode: 'account_key_unavailable' });
    expect(stored).toHaveLength(3);
  });

  it('carries username availability and release through the exact captured Home and typed acknowledgements', async () => {
    const checked = { username: 'candidate', availability: 'unavailable', suggestions: ['candidate1', 'candidate2'] };
    const released = { username: null, released: true, reservedUntilMs: 2_592_000_000 };
    const requests: Array<{ path: string; token: string | undefined; body: unknown }> = [];
    let current = true;
    app.post('/v1/account/username/check', async request => {
      requests.push({ path: request.url, token: request.headers.authorization, body: request.body });
      return checked;
    });
    app.post('/v1/account/username/release', async request => {
      requests.push({ path: request.url, token: request.headers.authorization, body: request.body });
      // Retirement cannot turn an acknowledged committed release into a false failure.
      current = false;
      return released;
    });
    const deps = createAccountServerActionDeps({ token: 'selected-home-token', serverId: 'home',
      serverHttpBaseUrl: 'http://account.test', isCredentialCurrent: () => current });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home' };
    expect(await deps.homeDomainAction!({ actionId: 'account.username.check', input: { username: 'Candidate' }, context })).toEqual(checked);
    expect(await deps.homeDomainAction!({ actionId: 'account.username.release', input: {}, context })).toEqual(released);
    expect(await deps.homeDomainAction!({ actionId: 'account.username.release', input: {}, context }))
      .toEqual({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
    expect(requests).toEqual([
      { path: '/v1/account/username/check', token: 'Bearer selected-home-token', body: { username: 'Candidate' } },
      { path: '/v1/account/username/release', token: 'Bearer selected-home-token', body: {} },
    ]);
  });

  it.each(['account.username.check', 'account.username.release'] as const)('reports missing %s on an older Home without falling back to username.set', async actionId => {
    let legacyWrites = 0;
    app.post('/v1/account/username', async () => { legacyWrites += 1; return { username: 'legacy' }; });
    const deps = createAccountServerActionDeps({ token: 'selected-home-token', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });
    expect(await deps.homeDomainAction!({ actionId, input: actionId === 'account.username.check' ? { username: 'candidate' } : {},
      context: { surface: 'cli', authority: 'present_user', serverId: 'home' } }))
      .toEqual({ ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` });
    expect(legacyWrites).toBe(0);
  });

  it('does not disclose a late availability read after its captured Account retires', async () => {
    let current = true;
    app.post('/v1/account/username/check', async () => {
      current = false;
      return { username: 'candidate', availability: 'available', suggestions: [] };
    });
    const deps = createAccountServerActionDeps({ token: 'selected-home-token', serverId: 'home',
      serverHttpBaseUrl: 'http://account.test', isCredentialCurrent: () => current });
    expect(await deps.homeDomainAction!({ actionId: 'account.username.check', input: { username: 'candidate' },
      context: { surface: 'cli', authority: 'present_user', serverId: 'home' } }))
      .toEqual({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
  });

  it('carries the complete managed provider lifecycle through exact Home routes with redacted typed output', async () => {
    const provider = managedIdentityProviderFixture();
    const lifecycleInput = {
      owner: { kind: 'home' as const },
      id: provider.id,
      expectedRevision: provider.revision,
      expectedSecurityRevision: provider.securityRevision,
    };
    const cases = [
      ['identity.providers.list', '/v1/identity/providers/list', { owner: { kind: 'home' } }, { items: [provider], unreadableCount: 0 }],
      ['identity.providers.create', '/v1/identity/providers/create', { owner: { kind: 'home' }, displayName: provider.displayName, config: provider.config, clientSecret: 'create-secret' }, provider],
      ['identity.providers.update', '/v1/identity/providers/update', { owner: { kind: 'home' }, id: provider.id, expectedRevision: provider.revision, displayName: 'Renamed' }, provider],
      ['identity.providers.secret.replace', '/v1/identity/providers/secret/replace', { owner: { kind: 'home' }, id: provider.id, expectedRevision: provider.revision, clientSecret: 'replacement-secret' }, provider],
      ['identity.providers.validate', '/v1/identity/providers/validate', lifecycleInput, provider],
      ['identity.providers.test.start', '/v1/identity/providers/test/start', lifecycleInput, { authorizeUrl: 'https://id.example.test/authorize', attemptId: 'attempt-1' }],
      ['identity.providers.test.consume', '/v1/identity/providers/test/consume', { owner: { kind: 'home' }, id: provider.id, resultHandle: 'result-1' }, { provider, testedAt: 3, subjectPresent: true }],
      ['identity.providers.enable', '/v1/identity/providers/enable', lifecycleInput, provider],
      ['identity.providers.disable', '/v1/identity/providers/disable', lifecycleInput, provider],
      ['identity.providers.remove.preview', '/v1/identity/providers/remove/preflight', { owner: { kind: 'home' }, id: provider.id, expectedRevision: provider.revision }, { provider, canRemove: true, blockers: { identityCount: 0, connectionCount: 0, affectedAccountIds: [] } }],
      ['identity.providers.remove', '/v1/identity/providers/remove', { owner: { kind: 'home' }, id: provider.id, expectedRevision: provider.revision }, { outcome: 'removed' }],
    ] as const;
    const observed: Array<{ path: string; authorization: string | undefined; body: unknown }> = [];
    for (const [, path, , output] of cases) {
      app.post(path, async (request) => {
        observed.push({ path: request.url, authorization: request.headers.authorization, body: request.body });
        return output;
      });
    }
    const deps = createAccountServerActionDeps({
      token: 'selected-home-token',
      serverId: 'selected-home-profile-id',
      serverIdentityId: 'selected-home-server-identity',
      serverHttpBaseUrl: 'http://account.test',
    });

    const results: unknown[] = [];
    for (const [actionId, , input] of cases) {
      results.push(await deps.homeDomainAction!({
        actionId,
        input,
        context: { surface: 'cli', authority: 'present_user', serverId: 'selected-home-profile-id' },
      }));
    }

    expect(observed.map(({ path }) => path)).toEqual(cases.map(([, path]) => path));
    expect(observed.every(({ authorization }) => authorization === 'Bearer selected-home-token')).toBe(true);
    expect(observed.map(({ body }) => body)).toEqual(cases.map(([, , input]) => input));
    expect(JSON.stringify(results)).not.toContain('create-secret');
    expect(JSON.stringify(results)).not.toContain('replacement-secret');
    expect(results.at(-1)).toEqual({ outcome: 'removed' });
  });

  it('preserves managed-provider domain failures without reflecting untrusted secret fields', async () => {
    const provider = managedIdentityProviderFixture();
    app.post('/v1/identity/providers/update', async (_request, reply) => reply.code(409).send({
      error: 'identity_provider_revision_conflict',
      current: provider,
    }));
    const deps = createAccountServerActionDeps({ token: 'selected-home-token', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });

    const result = await deps.homeDomainAction!({
      actionId: 'identity.providers.update',
      input: { owner: { kind: 'home' }, id: provider.id, expectedRevision: 1, displayName: 'Stale' },
      context: { surface: 'cli', authority: 'present_user', serverId: 'home' },
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'identity_provider_revision_conflict',
      error: 'identity_provider_revision_conflict',
      details: { error: 'identity_provider_revision_conflict', current: provider },
    });
    expect(JSON.stringify(result)).not.toContain('clientSecret');
  });

  it.each([405, 501])('fails an old Home provider route closed as unsupported at HTTP %s', async (status) => {
    app.post('/v1/identity/providers/list', async (_request, reply) => reply.code(status).send({ secret: 'do-not-reflect' }));
    const deps = createAccountServerActionDeps({ token: 'selected-home-token', serverId: 'home', serverHttpBaseUrl: 'http://account.test' });

    const result = await deps.homeDomainAction!({
      actionId: 'identity.providers.list',
      input: { owner: { kind: 'home' } },
      context: { surface: 'cli', authority: 'present_user', serverId: 'home' },
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:identity.providers.list',
    });
    expect(JSON.stringify(result)).not.toContain('do-not-reflect');
  });

  it('uses the Home execution authorization plus a fresh Machine signature instead of the daemon bearer', async () => {
    const installationIdentity = installationKeyPairFixture();
    const authorization = {
      v: 1 as const,
      token: 'home-minted-exact-invocation',
      binding: { custodianAccountId: 'account-1', installationId: 'installation-1',
        serverIdentityId: 'home',
        accountId: 'account-1',
        principalId: 'principal-1',
        credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1,
        machineId: 'machine-1',
        actionId: 'teams.archive',
        requestId: 'request-1',
        requestEnvelopeDigest: 'A'.repeat(43),
        target: { kind: 'machine' as const, machineId: 'machine-1' },
      },
    };
    let requests = 0;
    app.post('/v1/teams/archive', async (request) => {
      requests += 1;
      expect(request.headers.authorization).toBeUndefined();
      const framed = decodeExternalActionHttpBodyV1(request.body);
      expect(framed).not.toBeNull();
      expect(framed!.body).toEqual({ v: 1, teamId: 'team-1' });
      const headers = framed!.headers;
      expect(headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe('teams.archive');
      expect(headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      expect(headers[EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]).toBe(
        encodeExternalActionResolvedTargetV1(authorization.binding.target),
      );
      const signature = headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      expect(typeof signature).toBe('string');
      expect(verifyExternalActionMachineRequestV1({
        authorizationToken: authorization.token,
        effectActionId: 'teams.archive',
        target: authorization.binding.target,
        installationId: 'installation-1',
        requestId: authorization.binding.requestId,
        method: 'POST',
        path: '/v1/teams/archive',
        body: framed!.body,
        publicKey: installationIdentity.publicKey,
        signature: signature as string,
      })).toBe(true);
      return archivedTeamSummary;
    });
    const deps = createAccountServerActionDeps({
      token: 'daemon-bearer-must-not-cross',
      serverId: 'home',
      serverIdentityId: 'home',
      serverHttpBaseUrl: 'http://account.test',
      externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      externalActionMachineInstallationId: 'installation-1',
    });

    const result = await deps.homeDomainAction!({
      actionId: 'teams.archive',
      input: { v: 1, teamId: 'team-1' },
      context: {
        surface: 'api',
        authority: 'account_automation',
        externalActionTarget: authorization.binding.target,
        externalActionExecutionAuthorization: authorization,
      },
    }).catch(error => { throw routeErrors[0] ?? error; });
    expect(routeErrors.map(error => error.message)).toEqual([]);
    expect(result).toEqual(archivedTeamSummary);
    expect(requests).toBe(1);
  });

  it('binds preset mutations to their exact signed effect rather than sending the daemon bearer', async () => {
    const installationIdentity = installationKeyPairFixture();
    const body = { homeId: 'srv_preset', id: 'preset-a', expectedRevision: 1 };
    const authorization = {
      v: 1 as const,
      token: 'home-minted-preset-invocation',
      binding: { custodianAccountId: 'account-1', installationId: 'installation-1',
        serverIdentityId: 'srv_preset', accountId: 'account-1', principalId: 'principal-1',
        credentialId: 'credential-1', grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine-1',
        actionId: 'machines.presets.archive', requestId: 'request-preset', requestEnvelopeDigest: 'A'.repeat(43),
        target: { kind: 'machine' as const, machineId: 'machine-1' },
      },
    };
    app.post('/v1/machines/presets/archive', async (request, reply) => {
      expect(request.headers.authorization).toBeUndefined();
      const framed = decodeExternalActionHttpBodyV1(request.body);
      expect(framed).not.toBeNull();
      expect(framed!.body).toEqual(body);
      const headers = framed!.headers;
      expect(headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe('machines.presets.archive');
      expect(headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      expect(headers[EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]).toBe(encodeExternalActionResolvedTargetV1(authorization.binding.target));
      const signature = headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
      expect(typeof signature).toBe('string');
      expect(verifyExternalActionMachineRequestV1({
        authorizationToken: authorization.token, effectActionId: 'machines.presets.archive',
        target: authorization.binding.target, installationId: 'installation-1', requestId: authorization.binding.requestId,
        method: 'POST', path: '/v1/machines/presets/archive', body: framed!.body,
        publicKey: installationIdentity.publicKey, signature: signature as string,
      })).toBe(true);
      return reply.code(403).send({ kind: 'refused', code: 'permission_denied' });
    });
    const deps = createAccountServerActionDeps({
      token: 'daemon-bearer-must-not-cross', serverId: 'route-preset', serverIdentityId: 'srv_preset',
      serverHttpBaseUrl: 'http://account.test', externalActionMachineRequestPrivateKey: installationIdentity.secretKey,
      externalActionMachineInstallationId: 'installation-1',
    });
    const result = await deps.machinePresetAction!({
      actionId: 'machines.presets.archive', input: body,
      context: { surface: 'api', authority: 'account_automation', externalActionTarget: authorization.binding.target,
        externalActionExecutionAuthorization: authorization },
    }).catch(error => { throw routeErrors[0] ?? error; });
    expect(routeErrors.map(error => error.message)).toEqual([]);
    expect(result).toEqual({ kind: 'refused', code: 'permission_denied' });
  });

  it('does not send an externally authorized request when the Machine signing key is unavailable', async () => {
    let requests = 0;
    app.post('/v1/teams/archive', async () => {
      requests += 1;
      return archivedTeamSummary;
    });
    const deps = createAccountServerActionDeps({
      token: 'daemon-bearer-must-not-cross',
      serverId: 'home',
      serverIdentityId: 'home',
      serverHttpBaseUrl: 'http://account.test',
    });

    await expect(deps.homeDomainAction!({
      actionId: 'teams.archive',
      input: { v: 1, teamId: 'team-1' },
      context: {
        surface: 'api',
        authority: 'account_automation',
        externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
        externalActionExecutionAuthorization: {
          v: 1,
          token: 'proof-alone-is-insufficient',
          binding: { custodianAccountId: 'account-1', installationId: 'installation-1',
            serverIdentityId: 'home',
            accountId: 'account-1',
            principalId: 'principal-1',
            credentialId: 'credential-1',
            grant: API_TOKEN_FULL_GRANT_V1,
            machineId: 'machine-1',
            actionId: 'teams.archive',
            requestId: 'request-1',
            requestEnvelopeDigest: 'A'.repeat(43),
            target: { kind: 'machine', machineId: 'machine-1' },
          },
        },
      },
    })).resolves.toMatchObject({ ok: false });
    expect(requests).toBe(0);
  });
});

describe('Session access HTTP adapter', () => {
  let app = fastify();
  function acceptEncryptedSessionShareStatement() {
    app.get('/v1/account/encryption/currentness', async () => ({
      mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    }));
    app.patch('/v2/sessions/session-e2ee', async () => ({
      success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 1 }, agentState: { version: 0 },
    }));
  }
  let restore = () => {};
  beforeEach(() => {
    app = fastify();
    restore = installAxiosFastifyAdapter({ app, origin: 'http://access.test' });
  });
  afterEach(async () => { restore(); await app.close(); });

  it('uses the exact Home feature snapshot for direct-grant Session hydration', async () => {
    const sessionQueries: unknown[] = [];
    app.get('/v2/sessions/session-plain', async (request, reply) => {
      sessionQueries.push(request.query);
      if ((request.query as { accessProjectionVersion?: string }).accessProjectionVersion !== '1') {
        return reply.code(404).send({ error: 'session_access_session_not_found' });
      }
      return {
        // A Home answering accessProjectionVersion=1 must return the complete
        // current projection: SessionCurrentProjectionRecordV1Schema requires the
        // responsibility pair alongside effectiveAccess so an omission cannot be
        // read as an authoritative unassigned value.
        session: createCurrentSessionProjectionRecordFixture({
          id: 'session-plain',
          encryptionMode: 'plain',
          dataEncryptionKey: null,
          metadataVersion: 0,
          agentStateVersion: 0,
          effectiveAccess: ownerSessionAccessGrants().effectiveAccess,
        }),
      };
    });
    app.post('/v2/sessions/access-grants/set', async () => ({
      changed: true,
      grant: {
        subject: { kind: 'account', accountId: 'recipient-account' },
        accessLevel: 'view',
        canApprovePermissions: false,
      },
    }));
    const serverFeaturesSnapshot = {
      status: 'ready' as const,
      features: FeaturesResponseSchema.parse({
        features: {
          sessions: { enabled: true },
          sharing: { session: { enabled: true } },
        },
        capabilities: {},
      }),
    };
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: { token: 'bound-home-token', encryption: null },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
      resolveServerFeaturesSnapshot: async () => serverFeaturesSnapshot,
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: {
        sessionId: 'session-plain',
        subject: { kind: 'account', accountId: 'recipient-account' },
        accessLevel: 'view',
        canApprovePermissions: false,
      },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true });
    expect(sessionQueries).toEqual([{ accessProjectionVersion: '1' }]);
  });

  it.each([
    'add', 'refused-add', 'failed-withdrawal', 'failed-context-cleanup', 'refused-withdrawal',
    'ordinary-no-op-withdrawal', 'guarded-no-op-withdrawal', 'guarded-withdrawal',
  ] as const)('settles the Session access change and reconciles the share statement for %s', async scenario => {
    const noOp = scenario === 'ordinary-no-op-withdrawal' || scenario === 'guarded-no-op-withdrawal';
    const guarded = scenario === 'guarded-no-op-withdrawal' || scenario === 'guarded-withdrawal';
    const { encrypt, decrypt, encodeBase64: encode, decodeBase64: decode, getRandomBytes } = await import('./encryption');
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const { sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
    const { createSessionOwnerMetadataV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
    const holder = tweetnacl.box.keyPair();
    const sessionKey = new Uint8Array(32).fill(73);
    const opened = createSessionOwnerMetadataV1({ metadata: { path: '/work', host: 'holder' } });
    if (!opened.ok) throw new Error('Expected owner metadata fixture');
    const effects: string[] = [];
    let sealedShared = '';
    app.get('/v2/sessions/session-team', async () => ({ session: { id: 'session-team', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
      encryptionMode: 'e2ee', metadataLayoutVersion: 1, metadataVersion: 1, share: null, agentState: null, agentStateVersion: 0,
      metadata: encode(encrypt(sessionKey, 'dataKey', { v: 1,
        ...(scenario !== 'add' && scenario !== 'refused-add' ? { teamShareStatementV1: { v: 1, teamIds: ['team-1'], accountIds: ['recipient'] } } : {}) })),
      ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'dataKey', machineKey: holder.secretKey }, ownerMetadata: opened.ownerMetadata, randomBytes: getRandomBytes }),
      dataEncryptionKey: encode(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionKey, recipientPublicKey: holder.publicKey, randomBytes: getRandomBytes })) } }));
    app.get('/v1/account/encryption/currentness', async () => ({
      mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.patch('/v2/sessions/session-team', async (request, reply) => {
      effects.push('statement');
      sealedShared = (request.body as Readonly<{ sharedMetadata: Readonly<{ ciphertext: string }> }>).sharedMetadata.ciphertext;
      if (scenario !== 'add' && !noOp && !guarded) return reply.code(400).send({ error: 'Invalid parameters' });
      return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 0 } };
    });
    app.post('/v2/sessions/access-context/set', async () => {
      effects.push('context');
      return { changed: true, primaryTeamId: scenario === 'failed-context-cleanup' ? null : 'team-1' };
    });
    app.post('/v2/sessions/access-grants/list', async () => ({
      ...ownerSessionAccessGrants(), primaryTeamId: scenario === 'failed-context-cleanup' ? null : 'team-1',
    }));
    const subject = { kind: 'account' as const, accountId: 'recipient' };
    app.post('/v2/sessions/access-grants/remove', async (request, reply) => {
      effects.push('remove');
      expect(request.body).toEqual({ sessionId: 'session-team', subject, ...(guarded ? { onlyUnapprovedView: true } : {}) });
      if (scenario === 'refused-withdrawal') return reply.code(403).send({ error: 'session_access_forbidden' });
      return { changed: !noOp, subject };
    });
    const deps = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test',
      credentials: { token: 'bound-home-token', encryption: { type: 'dataKey', publicKey: holder.publicKey, machineKey: holder.secretKey } } });
    const recordActionOutputDiagnostic = vi.fn();
    const executor = createActionExecutor({
      ...deps, recordActionOutputDiagnostic,
    } as Parameters<typeof createActionExecutor>[0]);
    const context = { surface: 'cli', serverId: 'home', authority: 'present_user', bypassApprovals: true } as const;
    const result = scenario === 'failed-withdrawal' || scenario === 'refused-withdrawal' || noOp || guarded
      ? await executor.execute('session.access.grant.remove', {
        sessionId: 'session-team', subject, ...(guarded ? { onlyUnapprovedView: true } : {}),
      }, context)
      : await executor.execute('session.access.context.set', {
        sessionId: 'session-team', primaryTeamId: scenario === 'failed-context-cleanup' ? null : 'team-1',
      }, context);

    if (scenario === 'refused-add' || scenario === 'refused-withdrawal') {
      expect(result).toMatchObject({
        ok: false, errorCode: scenario === 'refused-add' ? 'metadata_privacy_upgrade_required' : 'session_access_forbidden',
      });
      expect(effects).toEqual(scenario === 'refused-add' ? ['statement'] : ['remove']);
      return;
    }
    if (scenario === 'failed-withdrawal' || scenario === 'failed-context-cleanup') {
      expect(result).toEqual({
        ok: true, result: scenario === 'failed-withdrawal' ? { changed: true, subject } : { changed: true, primaryTeamId: null },
      });
      expect(effects).toEqual([scenario === 'failed-withdrawal' ? 'remove' : 'context', 'statement']);
      expect(recordActionOutputDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'session.access.share_statement',
        failureCause: expect.objectContaining({ errorCode: 'metadata_privacy_upgrade_required' }),
      }));
      return;
    }
    if (noOp || guarded) {
      expect(result).toEqual({ ok: true, result: { changed: !noOp, subject } });
      if (noOp && guarded) {
        expect(effects).toEqual(['remove']);
      } else {
        expect(effects).toEqual(['remove', 'statement']);
        expect(decrypt(sessionKey, 'dataKey', decode(sealedShared))).toHaveProperty('teamShareStatementV1', {
          v: 1, teamIds: ['team-1'],
        });
      }
      return;
    }
    expect(result).toEqual({ ok: true, result: { changed: true, primaryTeamId: 'team-1' } });
    expect(effects).toEqual(['statement', 'context']);
    expect(decrypt(sessionKey, 'dataKey', decode(sealedShared))).toMatchObject({ teamShareStatementV1: { v: 1, teamIds: ['team-1'] } });
  });

  it('keeps supported older Homes on the released bare detail projection during grant preparation', async () => {
    const sessionQueries: unknown[] = [];
    app.get('/v2/sessions/session-plain', async (request) => {
      sessionQueries.push(request.query);
      return {
        session: createSessionRecordFixture({
          id: 'session-plain',
          encryptionMode: 'plain',
          dataEncryptionKey: null,
          metadataVersion: 0,
          agentStateVersion: 0,
        }),
      };
    });
    app.post('/v2/sessions/access-grants/set', async () => ({
      changed: true,
      grant: {
        subject: { kind: 'account', accountId: 'recipient-account' },
        accessLevel: 'view',
        canApprovePermissions: false,
      },
    }));
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: { token: 'bound-home-token', encryption: null },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
      resolveServerFeaturesSnapshot: async () => ({
        status: 'unsupported',
        reason: 'endpoint_missing',
      }),
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: {
        sessionId: 'session-plain',
        subject: { kind: 'account', accountId: 'recipient-account' },
        accessLevel: 'view',
        canApprovePermissions: false,
      },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true });
    expect(sessionQueries).toEqual([{}]);
  });

  it('uses the captured Home credential and descriptor transport for responsibility', async () => {
    app.post('/v2/sessions/responsibility/set', async (request) => {
      expect(request.headers.authorization).toBe('Bearer bound-home-token');
      expect(request.body).toEqual({ sessionId: 'session', responsibleAccountId: null });
      return { changed: true, responsibleAccountId: null, responsibleAccount: null, autoFollowed: false };
    });
    const deps = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' });
    await expect(deps.sessionAccessAction!({ actionId: 'session.responsibility.set', input: { sessionId: 'session', responsibleAccountId: null }, context: { surface: 'cli', serverId: 'home' } }))
      .resolves.toMatchObject({ changed: true, responsibleAccountId: null });
  });

  it.each([
    [409, 'session_responsibility_assignee_unavailable'],
    [403, 'session_access_forbidden'],
    [404, 'session_access_session_not_found'],
    [400, 'invalid_cursor'],
  ] as const)('preserves the typed Session responsibility failure from HTTP status %s', async (status, errorCode) => {
    app.post('/v2/sessions/responsibility/set', async (_request, reply) => reply.code(status).send({ error: errorCode }));
    const deps = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.responsibility.set',
      input: { sessionId: 'session', responsibleAccountId: null },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({ ok: false, errorCode, error: errorCode });
  });

  it('keeps the typed Home conflict from a conditional Team visibility grant', async () => {
    let body: unknown = { error: 'session_team_credential_binding_rejected', reason: 'resource_changed',
      statusCode: 422, message: 'PRIVATE_HOME_RESPONSE' };
    app.post('/v2/sessions/access-grants/set', async (request, reply) => {
      expect(request.headers.authorization).toBe('Bearer bound-home-token');
      expect(request.body).toMatchObject({ sessionId: 'guest-session', subject: { kind: 'team', teamId: 'reviewers' },
        requiredTeamCredential: { resourceId: 'reviewer-model', expectedResourceRevision: 1, deliveryMode: 'brokered' } });
      return reply.code(409).send(body);
    });
    const deps = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' });
    const grant = () => deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: { sessionId: 'guest-session', subject: { kind: 'team', teamId: 'reviewers' }, accessLevel: 'edit',
        canApprovePermissions: false, requiredTeamCredential: { resourceId: 'reviewer-model', expectedResourceRevision: 1, deliveryMode: 'brokered' } },
      context: { surface: 'cli', serverId: 'home' },
    });
    const expectedCause = { phase: 'dispatch', errorClass: 'HttpStatusError', errorCode: 'session_team_credential_binding_rejected',
      httpStatus: 409 };
    const rejected = await grant();
    expect(rejected).toMatchObject({ ok: false, errorCode: expectedCause.errorCode,
      failureCause: { ...expectedCause, nativeErrorReason: 'resource_changed' } });
    expect(JSON.stringify(rejected)).not.toContain('PRIVATE_');

    body = { error: 'session_team_credential_binding_rejected', reason: 'PRIVATE_NEW_REASON' };
    const newer = await grant();
    expect(newer).toMatchObject({ ok: false, errorCode: expectedCause.errorCode, failureCause: expectedCause });
    expect(JSON.stringify(newer)).not.toContain('PRIVATE_');

    body = { error: 'PRIVATE_UNRECOGNIZED_CONFLICT' };
    const unknown = await grant().catch((error: unknown) => error);
    expect(unknown).toMatchObject({ name: 'HttpStatusError', response: { status: 409 } });
    expect(JSON.stringify(unknown)).not.toContain('PRIVATE_');
  });

  it('preserves confirmed Session-access rollback without disclosing untrusted response content', async () => {
    let responseBody: unknown = { error: 'database_transaction_conflict_exhausted', statusCode: 503 };
    app.post('/v2/sessions/responsibility/set', async (_request, reply) => reply.code(503).send(responseBody));
    const deps = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' });
    const request = {
      actionId: 'session.responsibility.set' as const,
      input: { sessionId: 'session', responsibleAccountId: null },
      context: { surface: 'cli' as const, serverId: 'home' },
    };

    await expect(deps.sessionAccessAction!(request)).resolves.toEqual({
      ok: false, errorCode: 'database_transaction_conflict_exhausted', error: 'database_transaction_conflict_exhausted',
    });

    for (const body of [
      { error: 'database_transaction_conflict_exhausted' },
      { error: 'database_transaction_conflict_exhausted', statusCode: 503, token: 'PRIVATE_BEARER' },
      { error: 'PRIVATE_RESPONSE', statusCode: 503 },
    ]) {
      responseBody = body;
      const failure = await deps.sessionAccessAction!(request).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).toMatchObject({ response: { status: 503 } });
      expect(JSON.stringify(failure)).not.toContain('PRIVATE_');
    }
  });

  it('materializes a key-free direct E2EE grant through the bound credential before the physical mutation', async () => {
    acceptEncryptedSessionShareStatement();
    const callerMachineKey = new Uint8Array(32).fill(7);
    const callerPublicKey = deriveBoxPublicKeyFromSeed(callerMachineKey);
    const sessionDataKey = new Uint8Array(32).fill(9);
    const homeId = 'srv_home';
    const accountSecret = new Uint8Array(32).fill(52);
    const recipient = await createArtifactOwnerRecipientFixture({ homeId, accountId: 'recipient-account', accountSecret });
    const recipientKey = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(accountSecret)));
    const publishedCallerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: sessionDataKey,
      recipientPublicKey: callerPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(3),
    }));
    const physicalBodies: unknown[] = [];

    // An existing direct grant is not proof that its canonical recipient tuple
    // exists. The trusted host must still prepare current material; only the
    // physical transaction may decide that an existing tuple can be reused.
    app.post('/v2/sessions/access-grants/list', async request => (request.body as { prepareRecipientEnvelope?: boolean }).prepareRecipientEnvelope ? {
      kind: 'other', recipientAccountId: 'recipient-account',
      recipientEd25519Pk: recipient.recipientEd25519Pk, pqEnrollment: recipient.signedXWingRecipient,
    } : ownerSessionAccessGrants([{
      grant: {
        subject: { kind: 'account', accountId: 'recipient-account' },
        accessLevel: 'view',
        canApprovePermissions: false,
      },
      principal: {
        kind: 'account', accountId: 'recipient-account', firstName: 'Recipient',
        lastName: null, username: 'recipient', avatarUrl: null,
      },
      allowedTransitions: {
        accessLevels: ['view', 'edit', 'admin'], canChangePermissionDelegation: true, canRemove: true,
      },
    }]));
    app.get('/v2/sessions/session-e2ee', async () => ({
      session: createSessionRecordFixture({
        id: 'session-e2ee',
        encryptionMode: 'e2ee',
        dataEncryptionKey: publishedCallerEnvelope,
        ...sessionKeyBoundRowFields({ sessionDataKey, ownerMachineKey: callerMachineKey }),
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.post('/v2/sessions/access-grants/set', async (request) => {
      physicalBodies.push(request.body);
      return {
        changed: true,
        grant: {
          subject: { kind: 'account', accountId: 'recipient-account' },
          accessLevel: 'view',
          canApprovePermissions: false,
        },
      };
    });

    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: {
        token: 'bound-home-token',
        encryption: { type: 'dataKey', publicKey: callerPublicKey, machineKey: callerMachineKey },
      },
      serverId: 'home',
      serverIdentityId: homeId,
      serverHttpBaseUrl: 'http://access.test',
    });
    const publicInput = {
      sessionId: 'session-e2ee',
      subject: { kind: 'account' as const, accountId: 'recipient-account' },
      accessLevel: 'view' as const,
      canApprovePermissions: false,
    };

    const actionExecutor = createActionExecutor(deps as Parameters<typeof createActionExecutor>[0]);
    await expect(actionExecutor.execute(
      'session.access.grant.set',
      publicInput,
      { surface: 'cli', serverId: 'home', bypassApprovals: true },
    )).resolves.toMatchObject({ ok: true, result: { changed: true } });

    expect(publicInput).not.toHaveProperty('accountEnvelopeInput');
    expect(physicalBodies).toHaveLength(1);
    const physical = physicalBodies[0] as typeof publicInput & {
      accountEnvelopeInput: { v: 1; encryptedDataKey: string };
    };
    expect(SetSessionAccessGrantRequestV1Schema.safeParse(physical).success).toBe(true);
    expect(physical).toMatchObject(publicInput);
    expect(physical.accountEnvelopeInput.v).toBe(1);
    expect(openEncryptedDataKeyEnvelopeV1({
      envelope: Buffer.from(physical.accountEnvelopeInput.encryptedDataKey, 'base64'),
      recipient: recipientKey, kem: await loadXWingDraft11(), purpose: 'session',
    })).toEqual(sessionDataKey);
  });

  it('lets the canonical route reuse a retained recipient envelope when this host cannot reopen the Session DEK', async () => {
    const recipientContentKey = tweetnacl.box.keyPair();
    const recipientSigningKey = tweetnacl.sign.keyPair();
    const recipientContentKeySignature = signAccountContentKeyBindingV1({
      accountSigningSecretKey: recipientSigningKey.secretKey,
      contentPublicKey: recipientContentKey.publicKey,
    });
    const publicInput = {
      sessionId: 'session-e2ee',
      subject: { kind: 'account' as const, accountId: 'recipient-account' },
      accessLevel: 'view' as const,
      canApprovePermissions: false,
    };
    const physicalBodies: unknown[] = [];
    const authorizationHeaders: string[] = [];
    let retainedTupleState: 'valid' | 'missing' | 'invalid' | 'other_error' = 'valid';
    app.get('/v2/sessions/session-e2ee', async () => ({
      session: createSessionRecordFixture({
        id: 'session-e2ee',
        encryptionMode: 'e2ee',
        dataEncryptionKey: null,
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.get('/v1/user/recipient-account', async () => ({
      user: {
        id: 'recipient-account', firstName: 'Recipient', lastName: null, avatar: null,
        username: 'recipient', bio: null, badges: [], status: 'none',
        recipientEnvelopeReadiness: { status: 'available' },
        publicKey: Buffer.from(recipientSigningKey.publicKey).toString('hex'),
        contentPublicKey: encodeBase64(recipientContentKey.publicKey),
        contentPublicKeySig: encodeBase64(recipientContentKeySignature),
      },
    }));
    app.post('/v2/sessions/access-grants/set', async (request, reply) => {
      physicalBodies.push(request.body);
      authorizationHeaders.push(request.headers.authorization ?? '');
      if (retainedTupleState !== 'valid') {
        return reply.code(400).send({
          error: retainedTupleState === 'other_error'
            ? 'recipient_key_unavailable'
            : 'recipient_envelope_required',
        });
      }
      return {
        changed: true,
        grant: {
          subject: publicInput.subject,
          accessLevel: publicInput.accessLevel,
          canApprovePermissions: publicInput.canApprovePermissions,
        },
      };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'other-home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'server_target_mismatch',
      error: 'server_target_mismatch',
    });
    expect(physicalBodies).toEqual([]);
    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true });
    expect(physicalBodies).toEqual([publicInput]);
    retainedTupleState = 'missing';
    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'session_data_key_unavailable',
      error: 'session_data_key_unavailable',
    });
    retainedTupleState = 'invalid';
    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'session_data_key_unavailable',
      error: 'session_data_key_unavailable',
    });
    retainedTupleState = 'other_error';
    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'recipient_key_unavailable',
      error: 'recipient_key_unavailable',
    });
    expect(physicalBodies).toEqual([publicInput, publicInput, publicInput, publicInput]);
    expect(authorizationHeaders).toEqual([
      'Bearer bound-home-token',
      'Bearer bound-home-token',
      'Bearer bound-home-token',
      'Bearer bound-home-token',
    ]);
  });

  it('names the layout update when a legacy-layout Session has no retained recipient envelope', async () => {
    const callerMachineKey = new Uint8Array(32).fill(13);
    const publicInput = {
      sessionId: 'session-legacy',
      subject: { kind: 'account' as const, accountId: 'recipient-account' },
      accessLevel: 'view' as const,
      canApprovePermissions: false,
    };
    const physicalBodies: unknown[] = [];
    // Layout 0 accepts any record, so even the real Session key proves nothing there.
    app.get('/v2/sessions/session-legacy', async () => ({
      session: createSessionRecordFixture({
        id: 'session-legacy',
        encryptionMode: 'e2ee',
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
          purpose: 'machine',
          suite: 'legacy',
          dataKey: new Uint8Array(32).fill(31),
          recipientPublicKey: deriveBoxPublicKeyFromSeed(callerMachineKey),
          randomBytes: getRandomBytes,
        })),
        metadata: encodeBase64(encrypt(new Uint8Array(32).fill(31), 'dataKey', { v: 1 })),
      }),
    }));
    app.post('/v2/sessions/access-grants/set', async (request, reply) => {
      physicalBodies.push(request.body);
      return reply.code(400).send({ error: 'recipient_envelope_required' });
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: {
        token: 'bound-home-token',
        encryption: { type: 'dataKey', publicKey: deriveBoxPublicKeyFromSeed(callerMachineKey), machineKey: callerMachineKey },
      },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    const result = await deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'session_data_key_unavailable' });
    expect((result as { error: string }).error).toContain('session.access.layout.update');
    expect(physicalBodies).toEqual([publicInput]);
  });

  it('keeps a direct Plain grant key-free without requiring local encryption credentials', async () => {
    const physicalBodies: unknown[] = [];
    app.get('/v2/sessions/session-plain', async () => ({
      session: createSessionRecordFixture({
        id: 'session-plain',
        encryptionMode: 'plain',
        dataEncryptionKey: null,
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.post('/v2/sessions/access-grants/set', async (request) => {
      physicalBodies.push(request.body);
      return {
        changed: true,
        grant: {
          subject: { kind: 'account', accountId: 'recipient-account' },
          accessLevel: 'view',
          canApprovePermissions: false,
        },
      };
    });

    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });
    const publicInput = {
      sessionId: 'session-plain',
      subject: { kind: 'account' as const, accountId: 'recipient-account' },
      accessLevel: 'view' as const,
      canApprovePermissions: false,
    };

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true });
    expect(physicalBodies).toEqual([publicInput]);
  });

  it('does not submit a sealed direct-recipient envelope after the credential is replaced', async () => {
    acceptEncryptedSessionShareStatement();
    const managerKey = tweetnacl.box.keyPair();
    const homeId = 'srv_home';
    const recipient = await createArtifactOwnerRecipientFixture({
      homeId, accountId: 'recipient-account', accountSecret: new Uint8Array(32).fill(52),
    });
    const sessionDataKey = new Uint8Array(32).fill(19);
    const ownerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: sessionDataKey,
      recipientPublicKey: managerKey.publicKey,
      randomBytes: (length) => new Uint8Array(length).fill(3),
    }));
    const credentials = {
      token: 'bound-home-token',
      encryption: {
        type: 'dataKey' as const,
        publicKey: managerKey.publicKey,
        machineKey: managerKey.secretKey,
      },
    };
    let credentialCurrent = true;
    let mutationCalls = 0;
    app.get('/v2/sessions/session-e2ee', async () => ({
      session: createSessionRecordFixture({
        id: 'session-e2ee',
        encryptionMode: 'e2ee',
        dataEncryptionKey: ownerEnvelope,
        ...sessionKeyBoundRowFields({ sessionDataKey, ownerMachineKey: managerKey.secretKey }),
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.post('/v2/sessions/access-grants/list', async () => {
      credentialCurrent = false;
      return {
        kind: 'other', recipientAccountId: 'recipient-account',
        recipientEd25519Pk: recipient.recipientEd25519Pk, pqEnrollment: recipient.signedXWingRecipient,
      };
    });
    app.post('/v2/sessions/access-grants/set', async () => {
      mutationCalls += 1;
      return { changed: true };
    });
    const deps = createAccountServerActionDeps({
      token: credentials.token,
      credentials,
      isCredentialCurrent: async () => credentialCurrent,
      serverId: 'home',
      serverIdentityId: homeId,
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: {
        sessionId: 'session-e2ee',
        subject: { kind: 'account', accountId: 'recipient-account' },
        accessLevel: 'view',
        canApprovePermissions: false,
      },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'session_access_stale_scope',
      error: 'session_access_stale_scope',
    });
    expect(mutationCalls).toBe(0);
  });

  it('keeps Team grants on the key-free physical path without probing Session crypto', async () => {
    const physicalBodies: unknown[] = [];
    app.post('/v2/sessions/access-grants/set', async (request) => {
      physicalBodies.push(request.body);
      return {
        changed: true,
        grant: {
          subject: { kind: 'team', teamId: 'team-1' },
          accessLevel: 'edit',
          canApprovePermissions: false,
          requiredByTeamPolicy: false,
        },
      };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });
    const publicInput = {
      sessionId: 'session-e2ee',
      subject: { kind: 'team' as const, teamId: 'team-1' },
      accessLevel: 'edit' as const,
      canApprovePermissions: false,
    };

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true });
    expect(physicalBodies).toEqual([publicInput]);
  });

  it('lets the server commit an E2EE grant pending recipient setup without fabricating an envelope', async () => {
    const physicalBodies: unknown[] = [];
    app.post('/v2/sessions/access-grants/list', async () => ownerSessionAccessGrants());
    app.get('/v2/sessions/session-e2ee', async () => ({
      session: createSessionRecordFixture({
        id: 'session-e2ee',
        encryptionMode: 'e2ee',
        dataEncryptionKey: 'published-owner-envelope',
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.get('/v1/user/recipient-account', async () => ({
      user: {
        id: 'recipient-account',
        firstName: 'Recipient',
        lastName: null,
        avatar: null,
        username: 'recipient',
        bio: null,
        badges: [],
        status: 'none',
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
        publicKey: null,
        contentPublicKey: null,
        contentPublicKeySig: null,
      },
    }));
    app.post('/v2/sessions/access-grants/set', async (request) => {
      physicalBodies.push(request.body);
      return {
        changed: true,
        grant: {
          subject: { kind: 'account', accountId: 'recipient-account' },
          accessLevel: 'view',
          canApprovePermissions: false,
        },
      };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });
    const publicInput = {
      sessionId: 'session-e2ee',
      subject: { kind: 'account' as const, accountId: 'recipient-account' },
      accessLevel: 'view' as const,
      canApprovePermissions: false,
    };

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true });
    expect(physicalBodies).toEqual([publicInput]);
  });

  it('leaves recipient repair key-free for the canonical physical grant admission', async () => {
    acceptEncryptedSessionShareStatement();
    const physicalBodies: unknown[] = [];
    const callerMachineKey = new Uint8Array(32).fill(19);
    const callerPublicKey = deriveBoxPublicKeyFromSeed(callerMachineKey);
    const sessionDataKey = new Uint8Array(32).fill(23);
    const callerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: sessionDataKey,
      recipientPublicKey: callerPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(7),
    }));
    let preparationStatus = 200;
    app.post('/v2/sessions/access-grants/list', async (_request, reply) => {
      if (preparationStatus !== 200) return reply.code(preparationStatus).send({
        error: preparationStatus === 409 ? 'recipient_key_unavailable' : 'unsupported_action',
      });
      return { kind: 'unavailable', recipientAccountId: 'recipient-account', reason: 'encryption_inconsistent' };
    });
    app.get('/v2/sessions/session-e2ee', async () => ({
      session: createSessionRecordFixture({
        id: 'session-e2ee',
        encryptionMode: 'e2ee',
        dataEncryptionKey: callerEnvelope,
        ...sessionKeyBoundRowFields({ sessionDataKey, ownerMachineKey: callerMachineKey }),
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.post('/v2/sessions/access-grants/set', async (request) => {
      physicalBodies.push(request.body);
      return {
        changed: true,
        grant: {
          subject: { kind: 'account', accountId: 'recipient-account' },
          accessLevel: 'view',
          canApprovePermissions: false,
        },
      };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: {
        token: 'bound-home-token',
        encryption: { type: 'dataKey', publicKey: callerPublicKey, machineKey: callerMachineKey },
      },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: {
        sessionId: 'session-e2ee',
        subject: { kind: 'account', accountId: 'recipient-account' },
        accessLevel: 'view',
        canApprovePermissions: false,
      },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true });
    // A successful unavailable result can still commit the grant. Prepared
    // recipient refusals stop before the physical mutation.
    for (const [status, errorCode] of [
      [501, 'unsupported_action'],
      [409, 'recipient_key_unavailable'],
    ] as const) {
      preparationStatus = status;
      await expect(deps.sessionAccessAction!({
        actionId: 'session.access.grant.set',
        input: {
          sessionId: 'session-e2ee',
          subject: { kind: 'account', accountId: 'recipient-account' },
          accessLevel: 'view',
          canApprovePermissions: false,
        },
        context: { surface: 'cli', serverId: 'home' },
      })).resolves.toMatchObject({ ok: false, errorCode });
    }
    expect(physicalBodies).toEqual([{
      sessionId: 'session-e2ee',
      subject: { kind: 'account', accountId: 'recipient-account' },
      accessLevel: 'view',
      canApprovePermissions: false,
    }]);
  });

  it('keeps an E2EE Session grant key-free for a Plain recipient with retained binding columns', async () => {
    const physicalBodies: unknown[] = [];
    app.post('/v2/sessions/access-grants/list', async () => ownerSessionAccessGrants());
    app.get('/v2/sessions/session-e2ee', async () => ({
      session: createSessionRecordFixture({
        id: 'session-e2ee',
        encryptionMode: 'e2ee',
        dataEncryptionKey: 'published-owner-envelope',
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.get('/v1/user/recipient-account', async () => ({
      user: {
        id: 'recipient-account',
        firstName: 'Recipient',
        lastName: null,
        avatar: null,
        username: 'recipient',
        bio: null,
        badges: [],
        status: 'none',
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        // Retained legacy binding columns are deliberately present. The Account
        // mode/readiness owner, not key presence, decides this path is Plain.
        publicKey: '00'.repeat(32),
        contentPublicKey: encodeBase64(new Uint8Array(32).fill(5)),
        contentPublicKeySig: encodeBase64(new Uint8Array(64).fill(6)),
      },
    }));
    app.post('/v2/sessions/access-grants/set', async (request) => {
      physicalBodies.push(request.body);
      return {
        changed: true,
        grant: {
          subject: { kind: 'account', accountId: 'recipient-account' },
          accessLevel: 'view',
          canApprovePermissions: false,
        },
      };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });
    const publicInput = {
      sessionId: 'session-e2ee',
      subject: { kind: 'account' as const, accountId: 'recipient-account' },
      accessLevel: 'view' as const,
      canApprovePermissions: false,
    };

    await expect(deps.sessionAccessAction!({
      actionId: 'session.access.grant.set',
      input: publicInput,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true });
    expect(physicalBodies).toEqual([publicInput]);
  });

  it('does not disclose an untrusted domain error body', async () => {
    app.post('/v2/sessions/responsibility/set', async (_request, reply) => reply.code(403).send({ error: 'Forbidden', token: 'PRIVATE_BEARER' }));
    const deps = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' });
    const result = await deps.sessionAccessAction!({ actionId: 'session.responsibility.set', input: { sessionId: 'session', responsibleAccountId: null }, context: { surface: 'cli', serverId: 'home' } }).catch((error: unknown) => error);
    expect(result).toMatchObject({ code: 'Forbidden', response: { status: 403 } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_BEARER');
  });

  it('refuses another Home before sending the bound credential', async () => {
    let requests = 0;
    app.post('/v2/sessions/responsibility/set', async () => { requests++; return {}; });
    const deps = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' });
    await expect(deps.sessionAccessAction!({ actionId: 'session.responsibility.set', input: { sessionId: 'session', responsibleAccountId: null }, context: { surface: 'cli', serverId: 'other-home' } }))
      .resolves.toEqual({ ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' });
    expect(requests).toBe(0);
  });

  it('routes Session-access Actions through the declared Home transport and pins the bound Home', async () => {
    const requests: unknown[] = [];
    app.post('/v2/sessions/responsibility/set', async (request) => {
      requests.push({
        body: request.body,
        authorization: request.headers.authorization,
      });
      return { changed: true, responsibleAccountId: null, responsibleAccount: null, autoFollowed: false };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.responsibility.set',
      input: { sessionId: 'session', responsibleAccountId: null },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ changed: true, responsibleAccountId: null });
    expect(requests).toEqual([{
      body: { sessionId: 'session', responsibleAccountId: null },
      authorization: 'Bearer bound-home-token',
    }]);

    await expect(deps.sessionAccessAction!({
      actionId: 'session.responsibility.set',
      input: { sessionId: 'session', responsibleAccountId: null },
      context: { surface: 'cli', serverId: 'other-home' },
    })).resolves.toEqual({ ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' });
    expect(requests).toHaveLength(1);
  });

  it.each([
    {
      actionId: 'session.access.grant.set' as const,
      method: 'post' as const,
      path: '/v2/sessions/access-grants/set',
      input: {
        sessionId: 'session',
        subject: { kind: 'team' as const, teamId: 'team' },
        accessLevel: 'edit' as const,
        canApprovePermissions: false,
      },
    },
    {
      actionId: 'session.access.grant.remove' as const,
      method: 'post' as const,
      path: '/v2/sessions/access-grants/remove',
      input: { sessionId: 'session', subject: { kind: 'team' as const, teamId: 'team' } },
    },
    {
      actionId: 'session.access.context.set' as const,
      method: 'post' as const,
      path: '/v2/sessions/access-context/set',
      input: { sessionId: 'session', primaryTeamId: 'team' },
    },
    {
      actionId: 'session.responsibility.set' as const,
      method: 'post' as const,
      path: '/v2/sessions/responsibility/set',
      input: { sessionId: 'session', responsibleAccountId: null },
    },
    {
      actionId: 'session.public_link.create' as const,
      method: 'post' as const,
      path: '/v1/public-shares',
      input: { sessionId: 'session' },
    },
    {
      actionId: 'session.public_link.remove' as const,
      method: 'delete' as const,
      path: '/v1/sessions/session/public-share',
      input: { sessionId: 'session' },
    },
  ])('returns outcome_unknown when $actionId receives a malformed successful acknowledgement', async ({
    actionId,
    method,
    path,
    input,
  }) => {
    app.get('/v2/sessions/session', async () => ({
      session: createSessionRecordFixture({
        id: 'session',
        encryptionMode: 'plain',
        dataEncryptionKey: null,
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.route({ method: method.toUpperCase() as 'POST' | 'DELETE', url: path, handler: async () => ({}) });
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: { token: 'bound-home-token', encryption: null },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
      onPublicLinkIssued: link => { issued.push(link); },
    });

    await expect(deps.sessionAccessAction!({
      actionId,
      input,
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'outcome_unknown',
      error: 'outcome_unknown',
      details: { category: 'acknowledgement_schema' },
    });
  });

  it.each([
    {
      actionId: 'session.access.grants.list' as const,
      method: 'post' as const,
      path: '/v2/sessions/access-grants/list',
      input: { sessionId: 'session' },
    },
    {
      actionId: 'session.public_link.get' as const,
      method: 'get' as const,
      path: '/v1/sessions/session/public-share',
      input: { sessionId: 'session' },
    },
  ])('keeps malformed successful $actionId reads as invalid responses', async ({ actionId, method, path, input }) => {
    app.route({ method: method.toUpperCase() as 'GET' | 'POST', url: path, handler: async () => ({}) });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId,
      input,
      context: { surface: 'cli', serverId: 'home' },
    })).rejects.toThrow();
  });

  it('privately delivers a Plain public link with settings only and retains the URL for direct CLI delivery', async () => {
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const physicalBodies: unknown[] = [];
    let sessionReads = 0;
    app.get('/v2/sessions/session-plain', async () => {
      sessionReads += 1;
      return {
        session: createSessionRecordFixture({
          id: 'session-plain',
          encryptionMode: 'plain',
          dataEncryptionKey: null,
          metadataVersion: 0,
          agentStateVersion: 0,
        }),
      };
    });
    app.post('/v1/public-shares', async (request) => {
      physicalBodies.push({ url: request.url, body: request.body });
      return {
        publicShare: {
          id: 'share-plain',
          token: 'PHYSICAL_TOKEN_MUST_NOT_LEAK',
          expiresAt: null,
          maxUses: null,
          useCount: 0,
          isConsentRequired: false,
          createdAt: 1,
          updatedAt: 1,
          keyDerivation: 'fragment_v1',
        },
        viewerOrigin: 'https://public.example.test',
      };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
      onPublicLinkIssued: link => { issued.push(link); },
    });
    const logicalInput = { sessionId: 'session-plain', isConsentRequired: false, networkOff: false };
    const snapshot = JSON.parse(JSON.stringify(logicalInput));

    const result = await deps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: logicalInput,
      context: { surface: 'cli', serverId: 'home' },
    });
    expect(result).toMatchObject({ id: 'share-plain', updatedAt: 1, expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false });
    expect(logicalInput).toEqual(snapshot);
    expect(sessionReads).toBe(1);
    expect(physicalBodies).toHaveLength(1);
    const physical = (physicalBodies[0] as { body: Record<string, unknown> }).body;
    expect(physical.lookupId).toBe(issued[0]?.lookupId);
    expect(physical).toHaveProperty('keyDerivation', 'fragment_v1');
    expect(physical).not.toHaveProperty('token');
    expect(issued[0]?.url).toBe(`https://public.example.test/s/${issued[0]?.lookupId}#k=${issued[0]?.secret}`);
    expect(result).not.toHaveProperty('url');
    expect(JSON.stringify(physical)).not.toContain(issued[0]?.secret);
    expect(physical).not.toHaveProperty('encryptedDataKey');
    expect(physical).not.toHaveProperty('networkOff');
    expect(physical).toMatchObject({ isConsentRequired: false });
    expect(physical.subject).toEqual({ kind: 'session', id: 'session-plain' });
    const noCustody = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home', serverHttpBaseUrl: 'http://access.test' });
    await expect(noCustody.sessionAccessAction!({ actionId: 'session.public_link.create', input: logicalInput,
      context: { surface: 'cli', serverId: 'home' } })).resolves.toHaveProperty('url');
    expect(physicalBodies).toHaveLength(2);
    await expect(deps.sessionAccessAction!({ actionId: 'session.public_link.create',
      input: { ...logicalInput, networkOff: true }, context: { surface: 'cli', serverId: 'home' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    expect((physicalBodies[2] as { body: Record<string, unknown> }).body).toHaveProperty('networkOff', true);
    expect(issued).toHaveLength(1);
  });

  it('does not rotate an older Home publication through a Session route that strips new fields', async () => {
    let legacyPublication = 'retained-legacy-publication';
    let aliasMutations = 0;
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    app.get('/v2/sessions/session-plain', async () => ({ session: createSessionRecordFixture({
      id: 'session-plain', encryptionMode: 'plain', dataEncryptionKey: null, metadataVersion: 0, agentStateVersion: 0,
    }) }));
    // The predecessor owner route ignores unknown lookup/derivation fields and mutates its legacy publication.
    app.post('/v1/sessions/:sessionId/public-share', async () => {
      aliasMutations += 1;
      legacyPublication = 'silently-rotated';
      return { publicShare: { id: 'share-old', expiresAt: null, maxUses: null, useCount: 0,
        isConsentRequired: false, createdAt: 1, updatedAt: 2 } };
    });
    const host = createAccountServerActionDeps({ token: 'bound-home-token', serverId: 'home',
      serverHttpBaseUrl: 'http://access.test', onPublicLinkIssued: link => { issued.push(link); } });
    const result = await host.sessionAccessAction!({ actionId: 'session.public_link.create', input: { sessionId: 'session-plain' },
      context: { surface: 'cli', serverId: 'home' } });
    expect(aliasMutations).toBe(0);
    expect(legacyPublication).toBe('retained-legacy-publication');
    expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(issued).toEqual([]);
  });
  it('replays one lost public-link create with the identical physical body', async () => {
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const physicalBodies: string[] = [];
    let sessionReads = 0;
    app.get('/v2/sessions/session-plain', async () => {
      sessionReads += 1;
      return {
        session: createSessionRecordFixture({
          id: 'session-plain',
          encryptionMode: 'plain',
          dataEncryptionKey: null,
          metadataVersion: 0,
          agentStateVersion: 0,
        }),
      };
    });
    app.post('/v1/public-shares', async (request) => {
      physicalBodies.push(JSON.stringify(request.body));
      return {
        publicShare: {
          id: 'share-plain', expiresAt: null, maxUses: null, useCount: 0,
          isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1',
        },
        viewerOrigin: 'https://public.example.test',
      };
    });
    const installedAdapter = axios.getAdapter(axios.defaults.adapter);
    let publicationAttempts = 0;
    axios.defaults.adapter = async (config) => {
      if (config.method === 'post' && config.url?.endsWith('/v1/public-shares')) {
        publicationAttempts += 1;
        const response = await installedAdapter(config);
        if (publicationAttempts === 1) {
          throw Object.assign(new Error('response lost after Home commit'), { code: 'ECONNRESET' });
        }
        return response;
      }
      return await installedAdapter(config);
    };
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: { token: 'bound-home-token', encryption: null },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
      onPublicLinkIssued: link => { issued.push(link); },
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: { sessionId: 'session-plain', isConsentRequired: false },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toMatchObject({ id: 'share-plain' });

    expect(sessionReads).toBe(1);
    expect(physicalBodies).toHaveLength(2);
    expect(physicalBodies[1]).toBe(physicalBodies[0]);
    expect(issued).toHaveLength(1);
  });

  it('creates an E2EE public link by wrapping the exact-Home current Session DEK without leaking secrets', async () => {
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const callerMachineKey = new Uint8Array(32).fill(11);
    const callerPublicKey = deriveBoxPublicKeyFromSeed(callerMachineKey);
    const sessionDataKey = new Uint8Array(32).fill(29);
    const publishedCallerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: sessionDataKey,
      recipientPublicKey: callerPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(3),
    }));
    const physicalBodies: Array<{ body: Record<string, unknown> }> = [];
    app.get('/v2/sessions/session-e2ee', async () => ({
      session: createSessionRecordFixture({
        id: 'session-e2ee',
        encryptionMode: 'e2ee',
        dataEncryptionKey: publishedCallerEnvelope,
        ...sessionKeyBoundRowFields({ sessionDataKey, ownerMachineKey: callerMachineKey }),
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.post('/v1/public-shares', async (request) => {
      physicalBodies.push({ body: request.body as Record<string, unknown> });
      return {
        publicShare: {
          id: 'share-e2ee',
          token: 'PHYSICAL_TOKEN_MUST_NOT_LEAK',
          expiresAt: null,
          maxUses: null,
          useCount: 0,
          isConsentRequired: true,
          createdAt: 1,
          updatedAt: 1,
          keyDerivation: 'fragment_v1',
        },
        viewerOrigin: 'https://public.example.test',
      };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: {
        token: 'bound-home-token',
        encryption: { type: 'dataKey', publicKey: callerPublicKey, machineKey: callerMachineKey },
      },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
      onPublicLinkIssued: link => { issued.push(link); },
    });
    const logicalInput = { sessionId: 'session-e2ee', isConsentRequired: true };
    const snapshot = JSON.parse(JSON.stringify(logicalInput));

    const result = await deps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: logicalInput,
      context: { surface: 'cli', serverId: 'home' },
    });
    expect(result).toMatchObject({ id: 'share-e2ee', updatedAt: 1, expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: true });
    expect(logicalInput).toEqual(snapshot);
    expect(physicalBodies).toHaveLength(1);
    const physical = physicalBodies[0]!.body;
    const secret = issued[0]!.secret;
    expect(physical.lookupId).toBe(issued[0]?.lookupId);
    expect(physical.subject).toEqual({ kind: 'session', id: 'session-e2ee' });
    expect(physical).not.toHaveProperty('token');
    expect(typeof physical.encryptedDataKey).toBe('string');
    expect(decodeBase64(physical.encryptedDataKey as string)).toHaveLength(
      PUBLIC_SHARE_ENCRYPTED_DATA_KEY_CURRENT_V0_BYTES,
    );
    expect(openPublicShareDataKeyV1({ encryptedDataKey: physical.encryptedDataKey as string, secret })).toEqual(sessionDataKey);
    expect(openPublicShareDataKeyV1({ encryptedDataKey: physical.encryptedDataKey as string, secret: physical.lookupId as string })).toBeNull();
    expect(result).not.toHaveProperty('token');
    expect(result).not.toHaveProperty('encryptedDataKey');
    expect(result).not.toHaveProperty('url');
    expect(JSON.stringify(result)).not.toContain(physical.encryptedDataKey as string);
    expect(JSON.stringify(physical)).not.toContain(secret);
  });

  it('rejects a caller-authored public-link envelope before any effect', async () => {
    let sessionReads = 0;
    let mutations = 0;
    app.get('/v2/sessions/session-e2ee', async () => {
      sessionReads += 1;
      return { session: createSessionRecordFixture({ id: 'session-e2ee' }) };
    });
    app.post('/v1/public-shares', async () => {
      mutations += 1;
      return { publicShare: null };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: { sessionId: 'session-e2ee', token: 'caller-token', encryptedDataKey: 'caller-envelope' },
      context: { surface: 'cli', serverId: 'home' },
    })).rejects.toThrow();
    expect(sessionReads).toBe(0);
    expect(mutations).toBe(0);
  });

  it('fails closed on malformed current E2EE Session key material before publication', async () => {
    let mutations = 0;
    app.get('/v2/sessions/session-e2ee', async () => ({
      session: createSessionRecordFixture({
        id: 'session-e2ee',
        encryptionMode: 'e2ee',
        dataEncryptionKey: 'not-an-envelope',
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    app.post('/v1/public-shares', async () => {
      mutations += 1;
      return { publicShare: null };
    });
    const callerMachineKey = new Uint8Array(32).fill(11);
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: {
        token: 'bound-home-token',
        encryption: {
          type: 'dataKey',
          publicKey: deriveBoxPublicKeyFromSeed(callerMachineKey),
          machineKey: callerMachineKey,
        },
      },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: { sessionId: 'session-e2ee' },
      context: { surface: 'agent', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'session_data_key_unavailable',
      error: 'session_data_key_unavailable',
    });
    expect(mutations).toBe(0);
  });

  it('rechecks credential currentness after Session hydration and before publication', async () => {
    let currentnessChecks = 0;
    let sessionReads = 0;
    let mutations = 0;
    app.get('/v2/sessions/session-plain', async () => {
      sessionReads += 1;
      return {
        session: createSessionRecordFixture({
          id: 'session-plain',
          encryptionMode: 'plain',
          dataEncryptionKey: null,
          metadataVersion: 0,
          agentStateVersion: 0,
        }),
      };
    });
    app.post('/v1/public-shares', async () => {
      mutations += 1;
      return { publicShare: null };
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: { token: 'bound-home-token', encryption: null },
      isCredentialCurrent: async () => {
        currentnessChecks += 1;
        return currentnessChecks < 3;
      },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: { sessionId: 'session-plain' },
      context: { surface: 'mcp', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'session_access_stale_scope',
      error: 'session_access_stale_scope',
    });
    expect(sessionReads).toBe(1);
    expect(mutations).toBe(0);
  });

  it('sends nothing when public-link creation is cancelled or the scope goes stale', async () => {
    let sessionReads = 0;
    let mutations = 0;
    app.get('/v2/sessions/session-plain', async () => {
      sessionReads += 1;
      return {
        session: createSessionRecordFixture({
          id: 'session-plain',
          encryptionMode: 'plain',
          dataEncryptionKey: null,
          metadataVersion: 0,
          agentStateVersion: 0,
        }),
      };
    });
    app.post('/v1/public-shares', async () => {
      mutations += 1;
      return { publicShare: null };
    });
    const staleDeps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: { token: 'bound-home-token', encryption: null },
      isCredentialCurrent: async () => false,
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });
    await expect(staleDeps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: { sessionId: 'session-plain' },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'session_access_stale_scope',
      error: 'session_access_stale_scope',
    });
    const cancelled = new AbortController();
    cancelled.abort();
    const freshDeps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });
    await expect(freshDeps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: { sessionId: 'session-plain' },
      context: { surface: 'cli', serverId: 'home' },
      signal: cancelled.signal,
    })).resolves.toEqual({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
    expect(sessionReads).toBe(0);
    expect(mutations).toBe(0);
  });

  it('translates a committed public-link delete without ambiguous post-commit decoding', async () => {
    let mode: 'ok' | 'absent' | 'route_missing' = 'ok';
    app.delete('/v1/sessions/:sessionId/public-share', async (_request, reply) => {
      if (mode === 'ok') return { success: true };
      if (mode === 'absent') return reply.code(404).send({ error: 'Share not found' });
      return reply.code(404).send({ statusCode: 404, error: 'Not Found', message: 'Route DELETE:/v1/sessions/session-1/public-share not found' });
    });
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    mode = 'ok';
    await expect(deps.sessionAccessAction!({
      actionId: 'session.public_link.remove',
      input: { sessionId: 'session-1' },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({ changed: true });
    mode = 'absent';
    await expect(deps.sessionAccessAction!({
      actionId: 'session.public_link.remove',
      input: { sessionId: 'session-1' },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({ changed: false });
    mode = 'route_missing';
    await expect(deps.sessionAccessAction!({
      actionId: 'session.public_link.remove',
      input: { sessionId: 'session-1' },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:session.public_link.remove',
    });
  });

  it('reports cancellation after public-link mutation dispatch as an unknown outcome', async () => {
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    app.get('/v2/sessions/session-plain', async () => ({
      session: createSessionRecordFixture({
        id: 'session-plain',
        encryptionMode: 'plain',
        dataEncryptionKey: null,
        metadataVersion: 0,
        agentStateVersion: 0,
      }),
    }));
    const installedAdapter = axios.getAdapter(axios.defaults.adapter);
    axios.defaults.adapter = async (config) => {
      if (config.method === 'post' && config.url?.endsWith('/v1/public-shares')) {
        throw new axios.CanceledError('cancelled after dispatch', undefined, config);
      }
      return await installedAdapter(config);
    };
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      credentials: { token: 'bound-home-token', encryption: null },
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
      onPublicLinkIssued: link => { issued.push(link); },
    });

    await expect(deps.sessionAccessAction!({
      actionId: 'session.public_link.create',
      input: { sessionId: 'session-plain' },
      context: { surface: 'cli', serverId: 'home' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'outcome_unknown',
      error: 'outcome_unknown',
      details: { category: 'transport_error' },
    });
  });

  it.each([
    {
      actionId: 'session.access.grant.set' as const,
      input: {
        sessionId: 'session-1',
        subject: { kind: 'team' as const, teamId: 'team-1' },
        accessLevel: 'edit' as const,
        canApprovePermissions: false,
      },
    },
    {
      actionId: 'session.access.grant.remove' as const,
      input: {
        sessionId: 'session-1',
        subject: { kind: 'team' as const, teamId: 'team-1' },
      },
    },
  ])('does not dispatch an already-cancelled $actionId mutation', async ({ actionId, input }) => {
    let mutations = 0;
    app.post('/v2/sessions/access-grants/set', async () => {
      mutations += 1;
      return { changed: true };
    });
    app.post('/v2/sessions/access-grants/remove', async () => {
      mutations += 1;
      return { changed: true };
    });
    const cancelled = new AbortController();
    cancelled.abort();
    const deps = createAccountServerActionDeps({
      token: 'bound-home-token',
      serverId: 'home',
      serverHttpBaseUrl: 'http://access.test',
    });

    await expect(deps.sessionAccessAction!({
      actionId,
      input,
      context: { surface: 'mcp', serverId: 'home' },
      signal: cancelled.signal,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'cancelled',
      error: 'cancelled',
    });
    expect(mutations).toBe(0);
  });
});
