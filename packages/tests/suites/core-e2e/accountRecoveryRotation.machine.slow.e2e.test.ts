import { execFile } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_LIST_ACTION_ID_V1, WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { InternalTaskMutationOutputSchema, InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { ActionOperationGetV1ResponseSchema, ActionOperationRevisionEphemeralV1Schema, ActionOperationSnapshotV1Schema, type ActionOperationRevisionEphemeralV1 } from '@happier-dev/protocol/actions/operations/v1';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import {
  ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1,
  AccountApiTokenSelfV1Schema,
  parseAccountApiTokenBearerV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { buildProviderAccountUsageRecordId, type ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/account-usage-primitives';
import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from '@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility';
import { openProviderAccountUsageDaySummaryV1, PROVIDER_ACCOUNT_USAGE_DAY_MS } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { openProviderAccountUsageHistoryPageV4, openProviderAccountUsageRecordV4 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentEnvironmentCreateResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { buildMachineContentRootUpgradePathV1, MachineContentRootUpgradeStateV1Schema } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { PluginAccountSettingsReadResponseV1Schema } from '@happier-dev/protocol/plugins/settings/accountSettingsV1';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { AuthStatusEnvelopeSchema, SessionListEnvelopeSchema, SessionStatusEnvelopeSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { TEAM_CREDENTIAL_CREATE_ACTION_ID_V1, TEAM_CREDENTIAL_GET_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import { TeamCredentialCreateActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamCredentialResourceSummaryV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

import { ApiClient } from '../../../../apps/cli/src/api/api';
import { acquireRequesterAccountEncryptionCurrentness, sameRequesterAccountEncryptionCurrentness } from '../../../../apps/cli/src/api/client/accountEncryptionCurrentnessObservation';
import { readQualifiedConnectedAccountCredentialV4, readQualifiedProviderAccountUsageDaySummariesV4, readQualifiedProviderAccountUsageHistoryV4, readQualifiedProviderAccountUsageRecordV4 } from '../../../../apps/cli/src/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '../../../../apps/cli/src/api/clientCompatibility/cliClientCompatibility';
import { openResourceDataKeyEnvelope } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { openCliPrivateLabelForAccount } from '../../../../apps/cli/src/api/privateLabels';
import { storeConnectedServiceCredentialForAccount } from '../../../../apps/cli/src/cloud/connectedServices/storeConnectedServiceCredentialForAccount';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { openConnectedAccountContent } from '../../../../apps/cli/src/daemon/connectedServices/accountScopedCryptoMaterial';
import { normalizeAcquiredProviderAccountUsageSnapshot } from '../../../../apps/cli/src/daemon/connectedServices/accountUsage/acquiredSnapshot';
import { createProviderAccountUsagePersistenceScheduler } from '../../../../apps/cli/src/daemon/connectedServices/accountUsage/persistence';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions, resolveSessionRunnerRespawnAccountContent, restoreSpawnSessionOptionsFromRespawnDescriptor, SessionRunnerRespawnDescriptorV1Schema } from '../../../../apps/cli/src/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { signPluginInstallationPublisherHeader } from '../../../../apps/cli/src/plugins/installations/publisherProof';
import { createAccountPluginSettingsRecordStorage } from '../../../../apps/cli/src/plugins/runtime/context/accountPluginSettingsRecordStorage';
import { createStablePluginSettingsModel } from '../../../../apps/cli/src/plugins/runtime/invocation/services/settings';
import { readSessionMetadataViews } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';
import { observeSessionSocketEvents } from '../../../../apps/cli/src/session/transport/socket/sessionSocketAgentState';
import { createAuthoringMemoryClient } from '../../../../apps/cli/src/settings/authoringMemory/createAuthoringMemoryClient';
import { clearAuthoringMemoryLastUsedProfileIfEqual, readAuthoringMemoryLastUsedProfile } from '../../../../apps/cli/src/settings/profiles/readAuthoringMemoryLastUsedProfile';
import { createSkillStore } from '../../../../apps/cli/src/prompts/skills/store/skillStore';
import { authGetTokenAtEndpoint } from '../../../../apps/ui/sources/auth/flows/getToken';
import { readOriginalRecoveryContentKey } from '../../../../apps/ui/sources/auth/encryption/readOriginalRecoveryContentKey';
import { withAccountE2eeCustody } from '../../../../apps/ui/sources/auth/storage/tokenStorage';
import { prepareAccountRecoveryKeyRotation } from '../../../../apps/ui/sources/components/settings/account/prepareAccountRecoveryKeyRotation';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { enrollProjectDaemonHome, startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { claimTestHomeOwner } from '../../src/testkit/homeOwner';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';


const run = createRunDirs({ runLabel: 'account-recovery-rotation-machine' });

async function startRotatedMachine() {
  const testDir = run.testDir('re-pair');
  const localDirectory = await mkdtemp(join(tmpdir(), 'happier-account-rotation-machine-'));
  const cliHomeDir = join(localDirectory, 'cli');
  const claudeConfigDir = join(cliHomeDir, '.claude');
  const workspace = join(localDirectory, 'workspace');
  const originalSecret = randomBytes(32);
  let rotatedSecret: Uint8Array | undefined;
  let contentRoot: Uint8Array | undefined;
  let home: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
  try {
    await mkdir(workspace, { recursive: true });
    home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
      serverEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
        HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1',
        HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
        HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1',
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
      },
    });
    const { serverId, server: { baseUrl } } = home;
    const sourceOptions = home.sourceOptions;
    const login = (secret: Uint8Array, locator?: Uint8Array, expectedAccountId?: string) =>
      authGetTokenAtEndpoint({ endpointUrl: baseUrl, serverId, serverIdentityId: serverId,
        secret, locator, expectedAccountId });
    const original = await login(originalSecret);
    let bearer = original.token;
    const request = (path: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (!headers.has('authorization')) headers.set('authorization', `Bearer ${bearer}`);
      if (init?.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
      return fetch(new URL(path, baseUrl), { ...init, headers });
    };
    const profile = await request('/v1/account/profile');
    expect(profile.status).toBe(200);
    const { id: accountId } = await profile.json() as { id: string };

    const pair = (label: string, credentials: Readonly<{ token: string; secret: string }>, forceLogin?: false) =>
      enrollProjectDaemonHome({ serverUrl: baseUrl, serverId, sourceOptions, homeDir: cliHomeDir,
        testDir: join(testDir, label), account: { auth: { token: credentials.token }, uiCredentials: credentials }, forceLogin });
    const readCredential = async (cliServerId: string) => {
      const path = join(resolveCliHomeStoragePaths(cliHomeDir).serversDir, cliServerId, 'access.key');
      const credential = decodeStoredCredentials(JSON.parse(await readFile(path, 'utf8')));
      if (!credential) throw new Error('Production terminal login omitted its stored Machine credential');
      return credential;
    };
    const originalPairing = await pair('before-rotation', { token: bearer, secret: encodeBase64(originalSecret, 'base64url') });
    const originalMachine = await readCredential(originalPairing.serverId);
    const machineProfile = (token: string) => request('/v1/account/profile', { headers: { authorization: `Bearer ${token}` } });
    expect((await machineProfile(originalMachine.token)).status, 'initial terminal credential').toBe(200);

    await enrollAccountFromRecoverySecretV1({ homeId: serverId, accountId, recoverySecret: originalSecret, randomBytes,
      credentialIsCurrent: async () => bearer === original.token,
      mutate: async body => {
        const response = await request('/v1/account/encryption', { method: 'PATCH', body: JSON.stringify(body) });
        expect(response.status, 'PQ enrollment through Home').toBe(200);
        return AccountPqEnrollmentMutationResponseV1Schema.parse(await response.json());
      },
    });
    const rotation = await prepareAccountRecoveryKeyRotation({ request, accountId, homeId: serverId,
      homeOrigin: baseUrl, currentBackup: formatRecoveryKey(originalSecret), password: null });
    expect(await rotation.commit(), 'Account recovery rotation').toBe(true);
    expect((await request('/v1/account/profile')).status, 'retired Account credential').toBe(401);
    expect((await machineProfile(originalMachine.token)).status, 'retired terminal credential').toBe(401);

    const recovered = parseRecoveryKey(rotation.backup);
    if (!recovered.ok || !recovered.locator) throw new Error('Rotation omitted the tagged recovery backup');
    rotatedSecret = recovered.bytes;
    bearer = (await login(rotatedSecret, recovered.locator, accountId)).token;
    const legacyContentKey = await readOriginalRecoveryContentKey({ request, accountId, homeId: serverId,
      locator: recovered.locator, secret: rotatedSecret, assertCurrent: () => {} });
    const credentials = withAccountE2eeCustody({ token: bearer, secret: encodeBase64(rotatedSecret, 'base64url'),
      recoveryLocator: encodeBase64(recovered.locator, 'base64url'), legacyContentKey }, 'active');
    if (!('secret' in credentials)) throw new Error('Rotated Account recovery custody was omitted');

    const readCurrentness = async () => {
      const response = await request('/v1/account/encryption/currentness');
      expect(response.status, 'rotated Account currentness').toBe(200);
      return AccountEncryptionCurrentnessResponseSchema.parse(await response.json());
    };
    const currentness = await readCurrentness();
    expect(currentness).toMatchObject({ mode: 'e2ee', accountScopedWriteV2At: expect.any(Number),
      rotatedContentKeyFingerprint: expect.any(String) });
    contentRoot = deriveAccountContentRootV2(rotatedSecret);
    const accountXWingPk = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url');
    const reseal = await request('/v1/account/encryption/reseal/complete', { method: 'POST', body: JSON.stringify({
      accountXWingPk, expectedSettingsVersion: currentness.settingsVersion ?? 0, credentials: [],
    }) });
    expect(reseal.status, 'Account reseal completion').toBe(200);
    await waitFor(async () => (await readCurrentness()).accountScopedResealComplete === true,
      { context: 'rotated Account reseal completion' });
    expect(await claimTestHomeOwner({ server: home.server, accountId, dbProvider: 'sqlite',
      env: { NODE_OPTIONS: sourceOptions, HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1' } })).toMatchObject({ result: { status: 'claimed' } });

    const repaired = await pair('after-rotation', credentials, false);
    const repairedCredential = await readCredential(repaired.serverId);
    expect(repairedCredential.encryption?.type).toBe('rotatedContent');
    expect((await machineProfile(repairedCredential.token)).status, 're-paired terminal credential').toBe(200);

    const claude = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false });
    await mkdir(claudeConfigDir, { recursive: true });
    daemon = await startTestDaemon({ testDir: join(testDir, 'daemon'), happyHomeDir: cliHomeDir, requireMachineControlReady: true,
      env: { ...process.env, NODE_OPTIONS: sourceOptions, CI: '1', HAPPIER_HOME_DIR: cliHomeDir,
        HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl, HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_CLAUDE_CONFIG_DIR: claudeConfigDir, HAPPIER_CLAUDE_PATH: claude.executablePath,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' },
    });
    const cli = (label: string, args: string[]) => runCliJson({ testDir, cliHomeDir, serverUrl: baseUrl, webappUrl: baseUrl,
      label, env: { ...process.env, NODE_OPTIONS: sourceOptions },
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1],
      args,
    });
    const invokeCliAction = (actionId: ActionId, input: unknown, target?: 'machine') =>
      cli(actionId, ['actions', 'invoke', actionId, '--input-json', JSON.stringify(input), '--server-id', repaired.serverId,
        ...(target ? ['--machine-id', repaired.machineId, '--project-directory', workspace] : []), '--yes', '--json']);
    const invoke = async (actionId: ActionId, input: unknown, target?: 'machine') => {
      const result = await invokeCliAction(actionId, input, target);
      expect(result, actionId).toMatchObject({ ok: true });
      return result.data;
    };
    const installation = MachineInstallationIdentityV1Schema.parse(JSON.parse(await readFile(join(cliHomeDir, 'installation-identity.json'), 'utf8')));
    return { accountId, accountXWingPk, baseUrl, bearer, cli, cliHomeDir, createAccount: home.createAccount,
      sourceOptions, testDir, credentials,
      installation, invoke, invokeCliAction, originalMachine, repaired, repairedCredential,
      request, serverId, workspace, close };
  } catch (error) {
    try { await close(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Rotated Machine setup and cleanup failed'); }
    throw error;
  }

  async function close() {
    try { await daemon?.stop(); }
    finally {
      try { await home?.stop(); }
      finally {
        originalSecret.fill(0);
        rotatedSecret?.fill(0);
        contentRoot?.fill(0);
        await createSkillStore({ happyHomeDir: cliHomeDir }).retire();
        await rm(localDirectory, { recursive: true, force: true });
      }
    }
  }
}

describe('real Machine re-pair after Account recovery rotation', () => {
  let fixture: Awaited<ReturnType<typeof startRotatedMachine>>;
  // Cold nl1 reached daemon launch in 283 s, leaving 137 s for Machine readiness and cold-host variation.
  beforeAll(async () => { fixture = await startRotatedMachine(); }, 420_000);
  afterAll(async () => { await fixture?.close(); });

  it('creates a usable API token directly from the re-paired own Full terminal after recovery rotation', async () => {
    const { accountId, baseUrl, cliHomeDir, request, sourceOptions, testDir } = fixture;

    const env = sanitizeCliTestEnv({ ...process.env, CI: '1', NODE_OPTIONS: sourceOptions,
      HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl,
      HAPPIER_TOKEN: undefined, HAPPIER_ACCOUNT_SETTINGS_MODE: 'blocking',
      HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' });
    const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
    try {
      // The one-time token stays in memory instead of using the normal CLI log fixture.
      const { stdout } = await promisify(execFile)(launch.command, [
        ...launch.args, 'auth', 'api-tokens', 'create', '--label', 'After Account recovery rotation', '--yes', '--json',
      ], { cwd: launch.cwd, env: { ...env, ...launch.env } })
        .catch(() => { throw new Error('The rotated terminal command did not complete issuance'); });
      const data = readRecord(readRecord(JSON.parse(stdout)).data);
      const parsed = typeof data.token === 'string' ? parseAccountApiTokenBearerV1(data.token) : null;
      if (!parsed) throw new Error('The rotated terminal did not return a usable token');
      const authenticated = await request(ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1,
        { headers: { authorization: `Bearer ${data.token}` } });
      expect(authenticated.status).toBe(200);
      expect(AccountApiTokenSelfV1Schema.parse(await authenticated.json())).toMatchObject({
        accountId, credentialId: parsed.tokenId, accountEncryptionMode: 'e2ee',
      });
    } finally { await launch.cleanup?.(); }
  });

  async function waitForMachineContentRoot() {
    const { accountXWingPk, installation, repaired, repairedCredential, request } = fixture;
    const path = buildMachineContentRootUpgradePathV1(repaired.machineId);
    await waitFor(async () => {
      const proof = signPluginInstallationPublisherHeader({ identity: installation, machineId: repaired.machineId, path, body: null, method: 'GET' });
      const response = await request(path, { headers: { authorization: `Bearer ${repairedCredential.token}`,
        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof } });
      expect(response.status, 'Machine content-root acknowledgement read').toBe(200);
      const { slot } = MachineContentRootUpgradeStateV1Schema.parse(await response.json());
      if (slot?.phase !== 'ready') return false;
      expect(slot.acknowledgement).toMatchObject({ accountXWingPk, source: 'paired' });
      return true;
    }, { context: 're-paired Machine acknowledges the rotated Account key' });
  }

  it('creates and reopens a protected Session', async () => {
    const { baseUrl, bearer, cli, originalMachine, repaired, repairedCredential, workspace } = fixture;
    await waitForMachineContentRoot();
    const created = await cli('session-create-after-rotation', ['session', 'create', '--path', workspace, '--agent', 'claude',
      '--permission-mode', 'read-only', '--terminal-json', '{"mode":"plain"}', '--json']);
    expect(created).toMatchObject({ ok: true, kind: 'session_create', data: { session: { id: expect.any(String) } } });
    const data = created.data;
    if (!data || typeof data !== 'object' || !('session' in data) || !data.session || typeof data.session !== 'object'
      || !('id' in data.session) || typeof data.session.id !== 'string') throw new Error('CLI did not return a Session identity');
    const sessionId = data.session.id;

    const { sessions } = await fetchSessionsV2(baseUrl, bearer);
    const row = sessions.find(session => session.id === sessionId);
    if (!row?.dataEncryptionKey) throw new Error('Home did not persist the Session owner key');
    expect(readEncryptedDataKeyEnvelopeV1Tag(Buffer.from(row.dataEncryptionKey, 'base64'))).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    const detail = await fetchSessionV2(baseUrl, repairedCredential.token, sessionId);
    const rawSession = { ...detail, dataEncryptionKey: row.dataEncryptionKey };
    const ownerMetadata = SessionOwnerMetadataEnvelopeV1Schema.parse(detail.ownerMetadata);
    if (ownerMetadata.t !== 'encrypted') throw new Error('Home returned a plaintext Session owner document');
    expect(ownerMetadata.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
    const readback = readSessionMetadataViews({ credentials: repairedCredential, accountEncryptionMode: 'e2ee', rawSession });
    expect(readback).toMatchObject({ presentation: { content: { mode: 'e2ee', keyState: 'opened' } },
      ownerMetadata: { machineId: repaired.machineId, path: workspace } });
    expect(readSessionMetadataViews({ credentials: originalMachine, accountEncryptionMode: 'e2ee', rawSession }).ownerMetadata).toBeNull();

    // These answers name the kind of key this Machine holds. A kind the schema does not know refuses the whole answer.
    const encryption = { type: 'rotatedContent' };
    const listed = await cli('session-list-after-rotation', ['session', 'list', '--json']);
    expect.soft(listed, 'session list').toMatchObject({ ok: true, kind: 'session_list',
      data: { sessions: expect.arrayContaining([expect.objectContaining({ id: sessionId, encryption })]) } });
    expect.soft(SessionListEnvelopeSchema.safeParse(listed).error, 'session list contract').toBeUndefined();
    const status = await cli('session-status-after-rotation', ['session', 'status', sessionId, '--json']);
    expect.soft(status, 'session status').toMatchObject({ ok: true, kind: 'session_status', data: { session: { id: sessionId, encryption } } });
    expect.soft(SessionStatusEnvelopeSchema.safeParse(status).error, 'session status contract').toBeUndefined();
    const signedIn = await cli('auth-status-after-rotation', ['auth', 'status', '--json']);
    expect.soft(signedIn, 'auth status').toMatchObject({ ok: true, kind: 'auth_status', data: { encryption } });
    expect.soft(AuthStatusEnvelopeSchema.safeParse(signedIn).error, 'auth status contract').toBeUndefined();
  });

  it('seals Direct initial access at signed own-Machine birth', async () => {
    const { accountId, baseUrl, bearer, createAccount, invokeCliAction, repaired, repairedCredential, serverId, workspace } = fixture;
    await waitForMachineContentRoot();
    const { auth: recipient, credentials: recipientCredentials } = await createAccount('initial-access-recipient');
    const recipientId = await fetchAccountId(baseUrl, recipient.token);
    await setUsername(baseUrl, bearer, 'birth-owner');
    await setUsername(baseUrl, recipient.token, 'birth-recipient');
    await addFriend(baseUrl, bearer, recipientId);
    await addFriend(baseUrl, recipient.token, accountId);

    const now = Date.now();
    const spawn = await invokeCliAction('session.spawn_new', {
      executionTarget: { serverId, machineId: repaired.machineId },
      directory: { kind: 'path', path: workspace },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'read-only',
      approvalProfileId: null,
      configuration: { mode: { value: null, updatedAtMs: now },
        model: { value: null, updatedAtMs: now, selectionSource: 'explicit' },
        permissionIntent: { value: 'read-only', updatedAtMs: now }, options: {} },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      terminal: { mode: 'plain' },
      initialAccess: { grants: [
        { subject: { kind: 'account', accountId: recipientId }, accessLevel: 'view', canApprovePermissions: false },
      ] },
    }, 'machine');
    const error = spawn.error;
    const failure = error && typeof error === 'object' && 'details' in error ? error.details : undefined;
    const result = SessionSpawnNewActionResultV1Schema.safeParse(spawn.ok ? spawn.data : failure);
    const sessionId = result.success && 'sessionId' in result.data ? result.data.sessionId : undefined;
    // The terminal Action can fail after Home commits. Read the committed birth
    // and both envelopes even when the subsequent native Agent start fails.
    if (!sessionId) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      const message = error && typeof error === 'object' && 'message' in error ? error.message : undefined;
      throw new Error(`Signed own-Machine birth omitted the committed Session: ${code ?? 'no result'} ${message ?? ''}`);
    }

    const ownerRow = await fetchSessionV2(baseUrl, bearer, sessionId);
    const recipientRow = await fetchSessionV2(baseUrl, recipient.token, sessionId);
    if (typeof ownerRow.dataEncryptionKey !== 'string' || typeof recipientRow.dataEncryptionKey !== 'string') {
      throw new Error('Home did not return both committed Session envelopes');
    }
    const ownerEnvelope = Buffer.from(ownerRow.dataEncryptionKey, 'base64');
    const recipientEnvelope = Buffer.from(recipientRow.dataEncryptionKey, 'base64');
    expect(readEncryptedDataKeyEnvelopeV1Tag(ownerEnvelope)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    expect(readEncryptedDataKeyEnvelopeV1Tag(recipientEnvelope)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    const ownerKey = await openResourceDataKeyEnvelope({
      credentials: repairedCredential, dataEncryptionKey: ownerRow.dataEncryptionKey, purpose: 'session',
    });
    try {
      const recipientKey = await openResourceDataKeyEnvelope({
        credentials: recipientCredentials, dataEncryptionKey: recipientRow.dataEncryptionKey, purpose: 'session',
      });
      try {
        expect(Boolean(ownerKey && recipientKey && timingSafeEqual(ownerKey, recipientKey)), 'both Accounts open the same Session key')
          .toBe(true);
      } finally {
        recipientKey?.fill(0);
      }
    } finally {
      ownerKey?.fill(0);
    }
  });

  it('starts and reopens a Workflow Run with the re-paired Machine credential', async () => {
    const authoredDefinition = { version: 1, blocks: [{ kind: 'action', id: 'list-machines',
      actionId: MACHINE_LIST_ACTION_ID_V1, input: {} }] };
    const runId = randomUUID();
    const started = WorkflowRunStartResultV1Schema.parse(await fixture.invoke(WORKFLOW_RUN_START_ACTION_ID_V1, {
      runId, source: { kind: 'inline', definition: authoredDefinition }, executionTarget: { kind: 'session' },
    }, 'machine'));
    expect(started.run).toMatchObject({ id: runId, machineId: fixture.repaired.machineId });
    const opened = WorkflowRunGetResultV1Schema.parse(await fixture.invoke(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId }));
    expect(opened.authoredDefinition?.blocks).toMatchObject(authoredDefinition.blocks);
  });

  it('writes and reads a private Task and a launch Profile through the CLI', async () => {
    const title = 'Private Task after Account rotation';
    const created = InternalTaskMutationOutputSchema.parse(await fixture.invoke('tasks.internal.create', { fields: { title } }));
    if (created.status !== 'applied') throw new Error(`Task write settled as ${created.status}`);
    const taskId = created.todo.id;
    expect(InternalTaskReadOutputSchema.parse(await fixture.invoke('tasks.internal.read', { taskId })))
      .toMatchObject({ status: 'applied', todo: { id: taskId, title } });

    const now = Date.now();
    const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Profile after Account rotation', createdAt: now, updatedAt: now });
    const write = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.create'].parse(await fixture.invoke('launch_profiles.create', {
      profile, expectedRevision: 'absent',
    }));
    expect(write).toMatchObject({ status: 'updated', id: profile.id });
    expect(PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(await fixture.invoke('launch_profiles.read', { id: profile.id })))
      .toMatchObject({ status: 'present', profile: { id: profile.id, name: profile.name } });
  });

  it('answers an Environment create retry with the same Environment after re-pairing brought the original Account key', async () => {
    const { accountId, cli, credentials, installation, repaired, repairedCredential, serverId, workspace } = fixture;
    const encryption = repairedCredential.encryption;
    // The computer reads the original key from the Account's signed recovery history. It is the key the App read there.
    if (encryption?.type !== 'rotatedContent' || !encryption.legacyContentKey || !credentials.legacyContentKey) {
      throw new Error('Expected current Account custody with the original content key from re-pair');
    }
    expect(timingSafeEqual(encryption.legacyContentKey, Buffer.from(credentials.legacyContentKey, 'base64url')), 'the Account\'s original content key')
      .toBe(true);
    const name = 'Environment after Account rotation';
    const definition = { from: 'compose', document: 'services:\n  app:\n    image: nginx:1\n', profiles: [], services: ['app'] };
    const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId, name, requestKey: randomUUID(),
      newProject: { name, requestKey: randomUUID(), owner: { kind: 'account', accountId } },
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', retainPreviousDeployments: 1,
      controllerMachineId: repaired.machineId, buildMachineId: repaired.machineId,
      firstTargetLink: { machines: [{ machineId: repaired.machineId, installationId: installation.installationId }] }, definition,
    });
    const args = ['actions', 'invoke', DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, '--input-json', JSON.stringify(input),
      '--server-id', repaired.serverId, '--machine-id', repaired.machineId, '--project-directory', workspace, '--yes', '--json'];
    const create = async (label: string) => {
      const answer = await cli(label, args);
      expect(answer, label).toMatchObject({ ok: true });
      const result = DeploymentEnvironmentCreateResultV1Schema.parse(answer.data);
      if (!('environmentId' in result)) throw new Error(`${label} omitted the Environment`);
      return result;
    };
    const created = await create('environment-create-after-rotation');
    expect(created.replayed).toBeUndefined();
    // Home compares the commitment made from the original key, so the retry finds the first Environment.
    expect(await create('environment-create-retry-after-rotation')).toMatchObject({ environmentId: created.environmentId, replayed: true });
  });

  it('replaces a connected credential and reopens its shared Team resource label', async () => {
    const { accountId, baseUrl, invoke, repaired, repairedCredential } = fixture;
    const encryption = repairedCredential.encryption;
    if (encryption?.type !== 'rotatedContent') throw new Error('Expected only current Account custody from re-pair');
    const binding = { serviceId: 'github', profileId: 'rotation-journey' } as const;
    const record = (token: string) => buildConnectedServiceCredentialRecord({
      ...binding, now: Date.now(), kind: 'token', token: { token, providerAccountId: 'rotation-journey-account', providerEmail: null },
    });
    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const api = await ApiClient.create(repairedCredential);
      const first = await storeConnectedServiceCredentialForAccount({ api, credentials: repairedCredential, record: record('synthetic-first-token') });
      const replacement = record('synthetic-replacement-token');
      const second = await storeConnectedServiceCredentialForAccount({ api, credentials: repairedCredential, record: replacement });
      expect(second.credentialRevision).not.toBe(first.credentialRevision);
      const stored = await api.getConnectedServiceCredentialSealed(binding);
      if (!stored) throw new Error('Home did not return the replaced connected credential');
      expect(stored).toMatchObject({ credentialRevision: second.credentialRevision, sealed: { format: 'account_scoped_v2' } });
      expect(await openConnectedAccountContent({ credentials: repairedCredential, kind: 'credential', accountMode: 'e2ee',
        envelope: { t: 'encrypted', c: stored.sealed.ciphertext } })).toMatchObject({ status: 'opened', value: replacement });
    });

    const team = TeamCreationResultV1Schema.parse(await invoke('teams.create', {
      v: 1, name: 'Credential sharing after rotation', initialOwnerAccountId: accountId, requestKey: randomUUID(),
    }));
    const candidates = TeamCredentialSourceCandidateListOutputV1Schema.parse(await invoke('teams.credentials.sources.list', { teamId: team.id }));
    const candidate = candidates.candidates.find(row => row.source.kind === 'connected_account'
      && row.source.target.account.accountId === binding.profileId);
    if (!candidate) throw new Error('The rotated connected credential did not appear in the Team source census');
    const resourceId = randomUUID();
    const displayName = 'Team credential after Account rotation';
    const resource = TeamCredentialCreateActionOutputV1Schema.parse(await invoke(TEAM_CREDENTIAL_CREATE_ACTION_ID_V1, {
      teamId: team.id, resourceId, displayName, source: candidate.source,
      deliveryPolicy: { preferredAllowedModes: ['direct', 'brokered'] }, sessionUsePolicy: 'personal_allowed',
      brokerPlacement: { kind: 'machine', machineId: repaired.machineId }, requestPolicy: null,
      allMembersAllowedRoutes: ['direct', 'brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
    }));
    expect(resource.id).toBe(resourceId);
    const reopened = TeamCredentialResourceSummaryV1Schema.parse(await invoke(TEAM_CREDENTIAL_GET_ACTION_ID_V1, { resourceId }));
    expect(reopened).toMatchObject({ id: resourceId, teamId: team.id, source: candidate.source,
      brokerPlacement: { kind: 'machine', machineId: repaired.machineId }, displayName: { content: { t: 'encrypted' } } });
    expect(await openCliPrivateLabelForAccount({ label: reopened.displayName, encryption,
      binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), readPolicy: { kind: 'team-resource' } })).toBe(displayName);
  });

  it('persists and reopens Usage history and a completed-day summary from the re-paired Machine', async () => {
    const { accountId, baseUrl, repairedCredential, serverId } = fixture;
    const { token, encryption } = repairedCredential;
    if (encryption?.type !== 'rotatedContent') throw new Error('Expected only current Account custody from re-pair');

    const serviceId = 'openai-codex';
    const profileId = 'rotation-usage';
    const accountSubjectId = 'rotation-usage-provider-account';
    const ref = { service: BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID[serviceId].service, accountId: profileId };
    const nowMs = Date.now();
    const dayStartAtMs = (Math.floor(nowMs / PROVIDER_ACCOUNT_USAGE_DAY_MS) - 1) * PROVIDER_ACCOUNT_USAGE_DAY_MS;
    const range = { startAtMs: dayStartAtMs, endAtMs: dayStartAtMs + PROVIDER_ACCOUNT_USAGE_DAY_MS };
    const recordKey = { providerId: 'codex', accountSubjectId, subjectKind: 'account', quotaScope: 'account' } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const scope = { recordId, accountMode: 'e2ee', material: { type: 'contentRoot', contentRoot: encryption.contentRoot } } as const;

    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const api = await ApiClient.create(repairedCredential);
      const stored = await storeConnectedServiceCredentialForAccount({ api, credentials: repairedCredential,
        record: buildConnectedServiceCredentialRecord({ serviceId, profileId, now: nowMs, kind: 'oauth', expiresAt: nowMs + 3_600_000,
          oauth: { accessToken: 'synthetic-usage-access', refreshToken: 'synthetic-usage-refresh', idToken: null,
            scope: null, tokenType: null, providerAccountId: accountSubjectId, providerEmail: null },
        }),
      });
      const credential = await readQualifiedConnectedAccountCredentialV4({ token, ref });
      if (credential?.revisionSemantics !== 'revisioned') throw new Error('Home did not return a revisioned Usage credential');
      expect(credential).toMatchObject({ credentialRevision: stored.credentialRevision, metadata: { providerIdentity: { accountId: accountSubjectId } } });
      const targets = [{ source: { ref, bindingKind: 'account' as const }, expectedCredentialRevision: credential.credentialRevision,
        expectedConfigurationRevision: credential.configurationRevision }];

      const scheduler = createProviderAccountUsagePersistenceScheduler({ credentials: repairedCredential, randomBytes,
        now: Date.now, serverScope: serverId, accountScope: accountId });
      try {
        for (const [hour, used] of [[9, 19], [13, 61]] as const) {
          const observedAtMs = dayStartAtMs + hour * 3_600_000;
          const snapshot: ProviderAccountUsageSnapshotV1 = { v: 1, recordId, recordKey, providerId: recordKey.providerId,
            accountSubject: { kind: 'providerSubject', id: accountSubjectId }, observedAtMs, fetchedAtMs: observedAtMs,
            staleAfterMs: 300_000, source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
            meters: [{ meterId: 'weekly', label: 'Weekly quota', used, limit: 100, unit: 'requests', utilizationPct: used,
              resetsAt: null, status: 'ok', details: {} }],
          };
          expect(await scheduler.recordInBandSnapshot(normalizeAcquiredProviderAccountUsageSnapshot(snapshot,
            { kind: 'acquired', acquiredAtMs: observedAtMs }), { targets })).toMatchObject({ status: 'enqueued' });
          await scheduler.flush(10_000);
        }
      } finally { scheduler.dispose(); }

      const current = await readQualifiedProviderAccountUsageRecordV4({ token, recordId });
      if (current?.content.t !== 'encrypted') throw new Error('Home did not return the encrypted Usage record');
      expect(current.content.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
      expect(openProviderAccountUsageRecordV4({ ...scope, record: current }).meters[0]).toMatchObject({ used: 61, limit: 100 });

      const page = await readQualifiedProviderAccountUsageHistoryV4({ token, query: { recordId, history: { range, pageSize: 10 } } });
      if (!page) throw new Error('Home did not return the written Usage history');
      for (const { record: { content } } of page.entries) {
        if (content.t !== 'encrypted') throw new Error('Home returned a plaintext Usage observation');
        expect(content.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
      }
      expect(openProviderAccountUsageHistoryPageV4({ ...scope, page }).entries.map(entry => entry.snapshot.meters[0]?.used)).toEqual([19, 61]);

      const days = await readQualifiedProviderAccountUsageDaySummariesV4({ token, query: { recordId, range, includeCoverage: true } });
      const summary = days?.summaries.find(day => day.dayStartAtMs === dayStartAtMs)?.payload;
      if (!summary || summary.content.t !== 'encrypted') throw new Error('Home did not return the encrypted Usage day summary');
      expect(days?.missingDays).toEqual([]);
      expect(summary.coverage.observationCount).toBe(2);
      expect(summary.content.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
      const opened = openProviderAccountUsageDaySummaryV1({ ...scope, dayStartAtMs, content: summary.content });
      expect(opened).toMatchObject({ lastSnapshot: { meters: [{ used: 61, limit: 100 }] }, windows: [{ meterId: 'weekly', peakUsed: 61 }] });
    });
  });

  it('updates and reopens CLI Authoring Memory from the re-paired Machine', async () => {
    const { baseUrl, repairedCredential } = fixture;
    const key = 'lastUsedProfile';
    const profileId = 'rotation-authoring-profile';
    await runWithServerHttpBaseUrl(baseUrl, async () => {
      const authoring = await createAuthoringMemoryClient({ credentials: repairedCredential });
      const initial = await authoring.read(key);
      expect(initial.status).toBe('absent');
      const seeded = await authoring.mutate(key, 'absent', { value: profileId });
      if (seeded.status !== 'updated') throw new Error('Home did not accept the remembered Profile');
      expect(await readAuthoringMemoryLastUsedProfile(repairedCredential)).toBe(profileId);
      await clearAuthoringMemoryLastUsedProfileIfEqual(repairedCredential, profileId);
      const row = await authoring.read(key);
      if (row.status !== 'present' || row.content.t !== 'encrypted') throw new Error('Home did not retain the encrypted Authoring Memory update');
      expect(row.revision).toBeGreaterThan(seeded.revision);
      expect(row.content.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
      expect(await authoring.open(key, row.content)).toBeNull();
    });
  });

  it('updates and reopens Account plugin Settings from the re-paired Machine', async () => {
    const { accountId, baseUrl, repairedCredential, request } = fixture;
    const { token } = repairedCredential;
    const pluginId = 'example.rotation';
    const model = createStablePluginSettingsModel({ pluginId, contribution: {
      id: 'preferences', version: 1, title: 'Preferences', target: { kind: 'plugin' }, scope: 'account',
      fields: [{ id: 'theme', title: 'Theme', schema: { type: 'string' } }],
      presentation: { sections: [], subagentSections: [] },
    } });
    const observation = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl: baseUrl });
    try {
      const witness = await observation.readWitness();
      const storage = createAccountPluginSettingsRecordStorage({ readCredentials: async () => repairedCredential,
        resolveBaseUrl: () => baseUrl,
        isCurrentAccount: async credentials => credentials.token === token
          && sameRequesterAccountEncryptionCurrentness(await observation.read(), witness),
      });
      const access = await storage.bindOperation();
      expect(await access.readRecord(model)).toEqual({ status: 'absent' });
      const values = { theme: 'dim' };
      const written = await access.writeRecord(model, { expectedRevision: 'absent', values });
      if (written.status !== 'updated') throw new Error(`Account plugin Settings write returned ${written.status}`);

      const response = await request(`/v1/account/plugin-settings/${pluginId}`, { headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${token}`,
      } });
      expect(response.status).toBe(200);
      const raw = PluginAccountSettingsReadResponseV1Schema.parse(await response.json());
      if (raw.status !== 'present' || raw.content.t !== 'encrypted') throw new Error('Home did not retain encrypted plugin Settings');
      expect(raw.content.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
      const reopened = await storage.bindOperation();
      expect(await reopened.readRecord(model)).toEqual({ status: 'present', revision: written.revision, values });
    } finally { observation.dispose(); }
  });

  it('reseals and restores the Account-backed respawn descriptor when no device-local store is supplied', async () => {
    const { baseUrl, repairedCredential, workspace } = fixture;
    const environmentVariables = { HAPPIER_ROTATION_TEST_VALUE: 'restored-after-re-pair' };
    const spawnOptions = { directory: workspace, environmentVariables,
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } } as const;
    await runWithServerHttpBaseUrl(baseUrl, async () => {
      // An ordinary daemon boot provides DeviceLocal custody. Test the Account fallback at the descriptor owner with Home currentness.
      const accountContent = await resolveSessionRunnerRespawnAccountContent(spawnOptions, repairedCredential, undefined);
      if (!accountContent) throw new Error('Home did not admit Account custody for the respawn descriptor');
      const descriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions, { accountContent });
      const retained = SessionRunnerRespawnDescriptorV1Schema.parse(JSON.parse(JSON.stringify(descriptor)));
      expect(retained.sealedEnvironmentVariables?.format).toBe('account_scoped_v1');
      expect(retained.sealedEnvironmentVariables?.ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
      expect(retained.environmentVariables).toBeUndefined();
      expect(await restoreSpawnSessionOptionsFromRespawnDescriptor(retained, { credentials: repairedCredential }))
        .toMatchObject({ directory: workspace, environmentVariables });
    });
  });

  it('opens the Action operation revision that Home relays from the re-paired Machine', async () => {
    const { accountId, baseUrl, bearer, invoke, repaired, repairedCredential, serverId, workspace } = fixture;
    const encryption = repairedCredential.encryption;
    if (encryption?.type !== 'rotatedContent') throw new Error('Expected only current Account custody from re-pair');
    const target = { serverId, machineId: repaired.machineId };
    const projectPath = join(workspace, 'rotation-project');
    await mkdir(projectPath);
    let connected = false;
    let activityError: { cause: unknown } | undefined;
    const updates: ActionOperationRevisionEphemeralV1[] = [];
    const socket = observeSessionSocketEvents({ token: bearer, serverUrl: baseUrl, scope: 'user' }, {
      onConnected: () => { connected = true; },
      onError: cause => { activityError = { cause }; },
      onEphemeral: data => {
        const event = ActionOperationRevisionEphemeralV1Schema.safeParse(data);
        if (event.success && event.data.machineId === target.machineId) updates.push(event.data);
      },
    });
    const requireHealthyActivity = () => {
      if (activityError) throw new Error('Account Activity socket failed', activityError);
    };
    try {
      await waitFor(() => {
        requireHealthyActivity();
        return connected;
      }, { failFast: true, context: 'Account Activity socket' });
      const opened = OpenProjectResultV1Schema.parse(await invoke('projects.open', { ...target,
        source: { kind: 'folder', path: projectPath }, materialization: { kind: 'attach' },
      }, 'machine'));
      expect(opened).toMatchObject({ kind: 'opened', directory: projectPath });
      const openRevisions = () => updates.flatMap(({ content }) => {
        if (content.t !== 'encrypted') throw new Error('Home relayed a plaintext Action operation for an encrypted Account');
        expect(content.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)).toBe(true);
        const value = openAccountScopedBlobCiphertext({
          kind: 'action_operation_snapshot',
          material: { type: 'contentRoot', contentRoot: encryption.contentRoot },
          ciphertext: content.c,
        })?.value;
        return [ActionOperationSnapshotV1Schema.parse(value)];
      });
      const completed = () => {
        requireHealthyActivity();
        return openRevisions().find(item => item.actionId === 'projects.open' && item.state === 'succeeded');
      };
      await waitFor(() => Boolean(completed()), { failFast: true, context: 'encrypted completed Project Open Activity' });
      const operation = completed();
      if (!operation) throw new Error('Completed Project Open operation was not relayed');
      expect(operation.scope).toMatchObject({ accountId, machineId: target.machineId });
      const retained = ActionOperationGetV1ResponseSchema.parse(await invoke('action.operations.get', {
        ...target, operationId: operation.operationId,
      }, 'machine'));
      expect(retained).toMatchObject({ kind: 'found', operation: { operationId: operation.operationId, state: 'succeeded', result: opened } });
    } finally { await socket.dispose(); }
  });
});
