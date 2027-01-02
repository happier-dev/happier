import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { once } from 'node:events';
import { markRpcRequestDisposition } from '@happier-dev/sync-client/rpc/rpcDisposition';
import { configuration, reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createDaemonSessionMutationCustody } from '@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { startDaemonSessionControlRuntime } from '@/daemon/startup/startDaemonSessionControlRuntime';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { writeDaemonState } from '@/persistence';
import { setSessionArchivedState } from '@/session/services/setSessionArchivedState';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { handleSessionCommand } from '@/cli/commands/session/handleSessionCommand';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { spawnInlineNodeTestProcess } from '@/testkit/process/spawn';
import { registerSessionArchiveRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionArchiveRoutes';
import { installationRecipientFixture, installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { zstdCompressSync } from 'node:zlib';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { admitAccountWritePolicy, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { sealSessionRequesterBootstrapRpcRequestV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { projectSessionSharedMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectSessionWakeLaunchFromMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { buildPendingSessionWakeBindingV1, withPendingSessionWakeProofV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createRotatedE2eeAccount, createReadyMachineContentRootSlot } from '../../../../server/sources/testkit/rotatedAccount';
import { registerSessionAccessGrantRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionAccessGrantRoutes';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';
import { registerSessionPatchRoute } from '../../../../server/sources/app/api/routes/session/registerSessionPatchRoute';
import { registerSessionDataKeyEnvelopeRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionDataKeyEnvelopeRoutes';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createSignedAccountContentBinding } from '../../../../server/sources/testkit/accountEncryption';
import {
  enqueuePendingExecutionRunMessageViaHttp,
  enqueuePendingQueueV2MessageViaHttp,
  readPendingQueueV2ActivationCandidateFromServer,
} from '@/api/session/pendingQueueV2Transport';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encrypt, getRandomBytes } from '@/api/encryption';
import * as installationStore from '@/daemon/identity/store';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { db, getActivePrismaRuntime } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { auth } from '../../../../server/sources/app/auth/auth';
import { setEligibleMachineAccessGrantInTx } from '../../../../server/sources/testkit/machineAccessGrant.testkit';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { removeMachineAccessGrantInTx, resolveMachineAccess } from '../../../../server/sources/app/machines/machineAccess';
import { createSessionMachineAccessKeyInTx } from '../../../../server/sources/app/accessKeys/sessionMachineAccessKeyMutations';
import { enqueuePendingMessage, updatePendingRequestedAction } from '../../../../server/sources/app/session/pending/pendingMessageService';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { readManagedWakeTargets } from '../../../../server/sources/app/machines/managed/managedWake';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerSessionListingRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from '../../../../server/sources/app/api/routes/session/registerSessionReadBatchRoute';
import { sessionPendingRoutes } from '../../../../server/sources/app/api/routes/session/pendingRoutes';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../../../../server/sources/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountSettingsRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterSessionCredentialCustody, createRequesterSessionRuntimeContextResolver,
  resolveRequesterSessionBootstrapFromCustody } from '../sessionEncryption/requesterSessionCredentials';
import { activateRequesterPendingSession, createPendingSessionActivationRecovery } from './pendingSessionActivationRecovery';
import { computeDaemonSpawnRequestKey, createSpawnRequestCoalescer } from '../spawn/spawnRequestCoalescer';
import { resolveSpawnBackendIdentity } from '../spawn/resolveSpawnBackendIdentity';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import type { StoredCredentials } from '@/persistence';
import { activatePendingInactiveSession } from './activatePendingInactiveSession';
import { retireOrphanedTerminalControlServiceability } from './retireOrphanedTerminalControlServiceability';
import { legacyPidSessionTrackingKey } from './sessionTrackingKey';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { proveMachineRpcAccountRequestV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import type { RpcHandler } from '@/api/rpc/types';
import { registerPrivateSpawnSessionRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { validateEnvVarRecordStrict } from '@/terminal/runtime/envVarSanitization';
import { selectPendingProviderInvocation } from '../../../../server/sources/app/session/pending/selectPendingProviderInvocation';
import { prepareExecuteSpawnSessionRequest } from '../startup/prepareExecuteSpawnSessionRequest';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import type { Metadata } from '@/api/types';
import { resolveWorkflowSessionConversation } from '../workflows/invocationRecoveryObserver';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

import { enqueueSessionOpenRequest } from '@/session/services/enqueueSessionOpenRequest';
import { deriveSessionInputEqualityTagV1, openSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

describe('managed Pending rearm through Home and daemon reconnect', () => {
  let database: LightSqliteHarness;
  beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-pending-recovery-', initAuth: true,
      env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_SHARING__SESSION__ENABLED: '1' } });
  }, 120_000);
  afterAll(async () => { if (database) await database.close(); });

  it.each([
    { name: 'wakes an own stopped encrypted SELF Session from its exact queued message on reconnect', source: 'self' },
    { name: 'wakes an idle-stopped Session once from a message sent while its computer was away, also after a daemon restart', source: 'away' },
    { name: 'wakes the retired host for an attached Run without a foreground message', source: 'run' },
    { name: 'wakes an idle encrypted Session for a guest’s new Run open request', source: 'guest-open' },
    { name: 'tells an editor the owner stopped the plain Session before starting a Run', source: 'guest-open-held-plain' },
    { name: 'tells an editor the owner stopped the encrypted Session before starting a Run', source: 'guest-open-held-e2ee' },
    { name: 'keeps the existing Run refusal when a managing Session authored the Stop', source: 'guest-open-held-manager' },
    { name: 'wakes an idle encrypted Session for a guest’s attached Run input', source: 'guest-run' },
    { name: 'does not wake an explicitly stopped Session for an attached Run', source: 'stopped-run' },
    { name: 'does not wake an explicitly stopped Session for Run recovery', source: 'stopped-run', recoversRun: true },
    { name: 'leaves a message queued that asked for no start', source: 'queue-only' },
    { name: 'holds the unreadable queued message for an own stopped encrypted Session on reconnect', source: 'unreadable' },
    { name: 'wakes a migrated Session under an older key kind via the sender Account proof', source: 'proof' },
    { name: 'keeps a proved message waiting until this computer has received the Account key', source: 'proof-before-key' },
    { name: 'wakes a not yet migrated Session via the sender Account proof without a local conversation', source: 'proof-layout-0' },
    { name: 'keeps a proved message for a not yet migrated Session waiting until this computer has the Account key, then starts it once', source: 'proof-layout-0-before-key' },
    { name: 'keeps a released App message waiting until this computer has the Account key, then starts it once', source: 'released-before-key' },
    { name: 'starts a released Session once for a message sent while its updated computer was still starting, before the Account key arrived', source: 'released-before-key', computerIsStarting: true },
    { name: 'leaves a Session its owner stopped alone for a guest message sent while the computer was still starting', source: 'own-computer-guest-stopped', computerIsStarting: true },
    { name: 'holds a proved message when the sealed owner metadata names another Session', source: 'other-session' },
    { name: 'holds a message under a replaced Session key although the real local conversation exists', source: 'swapped-key' },
    { name: 'wakes the first input still waiting after a start that stopped before taking it', source: 'first' },
    { name: 'opens a prepared no-folder Session for its first queued input', source: 'first-no-folder' },
    { name: 'recovers one prepared authored Bot input after the App closes on a plain Account', source: 'prepared-authored-plain' },
    { name: 'recovers one prepared authored Bot input after the App closes on an encrypted Account', source: 'prepared-authored-e2ee' },
    { name: 'wakes an own stopped encrypted Session created before recovery replacement', source: 'historical' },
    { name: 'wakes a released App message by resuming its exact compressed Codex conversation', source: 'released' },
    { name: 'wakes a released App message after the daemon settled the runner that died with the old version', source: 'released-dead-runner' },
    { name: 'keeps a released App message waiting when its own start has already moved the Session to the new metadata layout', source: 'starting' },
    { name: 'holds a released App message when the compressed Codex transcript folder differs', source: 'other-folder' },
    { name: 'wakes an encrypted managed Session from a named guest editor message with the owner launch policy', source: 'guest' },
    { name: 'wakes an idle-stopped encrypted Session on its owner\'s own computer from a named guest editor message', source: 'own-computer-guest' },
    { name: 'leaves a Session its owner stopped alone for a named guest editor message', source: 'own-computer-guest-stopped' },
    { name: 'holds an encrypted managed guest message when the sealed share has no matching recipient', source: 'unnamed-guest' },
    { name: 'holds a message under an own key when the owner metadata does not name the Session', source: 'unnamed' },
    { name: 'wakes from the sender Account proof when the owner metadata does not name the Session', source: 'unnamed-proof' },
    { name: 'holds a message under an own key when Home serves the Session without owner metadata', source: 'own-key-layout-0' },
    { name: 'wakes a Plain Session on an encrypted Account from the sender Account proof', source: 'plain-proof' },
    { name: 'wakes a migrated Plain Session on an encrypted Account from the sender Account proof', source: 'plain-proof-migrated' },
    { name: 'holds a Plain Session message changed after its sender proved it', source: 'plain-text' },
    { name: 'holds a Plain Session message when the folder changed after its sender proved it', source: 'plain-folder' },
    { name: 'holds a Plain Session message when the permission mode changed after its sender proved it', source: 'plain-mode' },
    { name: 'holds a Plain Session message without a proof although the real local conversation exists', source: 'plain-unproved' },
    { name: 'refuses a released App message for an Agent without a readable conversation, then starts it by its owner\'s press', source: 'pressed' },
    { name: 'refuses a released App message after a rename, then starts it by its owner\'s press', source: 'pressed-renamed' },
  ] as const)('$name', async ({ source, ...row }) => {
    const computerIsStarting = 'computerIsStarting' in row;
    const guestOpen = source === 'guest-open';
    const guestOpenHeld = source.startsWith('guest-open-held-');
    const plainAccount = source === 'prepared-authored-plain' || source === 'guest-open-held-plain';
    const preparedAuthored = source === 'prepared-authored-plain' || source === 'prepared-authored-e2ee';
    const firstNoFolder = source === 'first-no-folder' || preparedAuthored;
    const templateBirth = source === 'first' || firstNoFolder;
    const directory = await mkdtemp(join(tmpdir(), 'own-encrypted-pending-'));
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const identity = await installationStore.readOrCreateInstallationIdentity(join(directory, 'installation.json'));
    const readInstallation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
    const homeStatuses: Array<{ path: string; status: number }> = [];
    app.addHook('onResponse', async (request, reply) => {
      homeStatuses.push({ path: request.url, status: reply.statusCode });
    });
    let restore: (() => void) | undefined;
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    try {
      const seed = preparedAuthored ? 88 : firstNoFolder ? 87 : source === 'first' ? 85 : 86;
      const oldEncryption = { type: 'legacy' as const, secret: source === 'historical'
        ? new Uint8Array(32).fill(seed) : getRandomBytes(32) };
      const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(oldEncryption)).publicKey;
      const rotated = !plainAccount && (templateBirth || source === 'historical') ? await createRotatedE2eeAccount({ seed }) : null;
      const owner = rotated ? { id: rotated.accountId } : await db.account.create({ data: plainAccount
        ? { encryptionMode: 'plain' }
        : { ...createSignedAccountContentBinding(contentPublicKey, tweetnacl.sign.keyPair.fromSeed(oldEncryption.secret)),
          encryptionMode: 'e2ee' } });
      const encryption = rotated ? { type: 'rotatedContent' as const, contentRoot: rotated.rotatedRoot,
        recoveryLocator: tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed)).publicKey } : oldEncryption;
      const authoringEncryption = source === 'historical' ? oldEncryption : encryption;
      const guestEncryption = { type: 'legacy' as const, secret: getRandomBytes(32) };
      const guestContentPublicKey = tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(guestEncryption)).publicKey;
      const ownComputerGuest = source === 'own-computer-guest' || source === 'own-computer-guest-stopped' || source === 'guest-run' || guestOpen || guestOpenHeld;
      const guest = source === 'guest' || source === 'unnamed-guest' || ownComputerGuest ? await db.account.create({ data: {
        ...createSignedAccountContentBinding(guestContentPublicKey, tweetnacl.sign.keyPair.fromSeed(guestEncryption.secret)),
        encryptionMode: 'e2ee',
      } }) : null;
      const token = await auth.createToken(guest?.id ?? owner.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
      const daemonToken = await auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
      const credentials = { token: daemonToken, encryption: plainAccount ? null : encryption };
      const homeId = await getOrCreateServerIdentityId();
      const machineId = randomUUID();
      const sessionId = randomUUID();
      const target = { homeId, accountId: owner.id, sessionId, machineId, installationId: identity.installationId };
      const machineKey = createMachineDataEncryptionKeyV1({
        material: oldEncryption, randomBytes: getRandomBytes,
      });
      const machineMetadata = { host: 'own-host', platform: 'linux', happyCliVersion: 'test', homeDir: directory, happyHomeDir: directory };
      await db.machine.create({ data: {
        id: machineId, accountId: owner.id, active: !preparedAuthored, installationId: identity.installationId,
        installationPublicKey: decodeBase64(identity.publicKey, 'base64url'), installationMlDsa65PublicKey: decodeBase64(readInstallationMlDsa65PublicKey(identity), 'base64url'), installationXWingPublicKey: installationXWingPublicKeyFixture(decodeBase64(readInstallationMlDsa65PublicKey(identity), 'base64url')),
        metadata: plainAccount ? encodePlainMachineStoredContent(machineMetadata)
          : encodeBase64(encrypt(machineKey.encryptionKey, machineKey.encryptionVariant, machineMetadata), 'base64'),
        dataEncryptionKey: plainAccount ? decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') : machineKey.dataEncryptionKey,
        operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: 'recoversRun' in row ? [1, 2, 3] : [1, 2] } },
        operationProtocolCapabilitiesRevision: 1,
      } });
      // An updated computer registers with its second key before it says what it can do.
      if (computerIsStarting) await db.machine.update({ where: { id: machineId }, data: { installationXWingPublicKey: new Uint8Array(1216).fill(7),
        operationProtocolCapabilities: getActivePrismaRuntime().DbNull, operationProtocolCapabilitiesRevision: null } });
      if (rotated) await db.machine.update({ where: { id: machineId }, data: {
        contentRootUpgradeV1: await createReadyMachineContentRootSlot({ accountId: owner.id, machineId,
          installationId: identity.installationId, installation: { ed25519PublicKey: decodeBase64(identity.publicKey, 'base64url'),
            secretKey: decodeBase64(identity.privateKey, 'base64url') }, currentRecipient: rotated.currentRecipient,
          installationXWingPublicKey: installationXWingPublicKeyFixture(decodeBase64(readInstallationMlDsa65PublicKey(identity), 'base64url')) }),
      } });
      const managed = guest && !ownComputerGuest ? await db.managedMachine.create({ data: {
        homeId, custodianAccountId: owner.id, controllerMachineId: machineId, controllerInstallationId: identity.installationId,
        enrolledMachineId: machineId, admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
        launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Own machine', choices: {} },
        resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
        observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
      } }) : null;
      const plain = plainAccount || source.startsWith('plain-');
      const pressed = source === 'pressed' || source === 'pressed-renamed';
      const agentId = pressed ? 'opencode' as const : 'codex' as const;
      const beforeKey = source === 'proof-before-key' || source === 'proof-layout-0-before-key' || source === 'released-before-key';
      const layout0 = beforeKey && source !== 'proof-before-key' || source === 'released' || source === 'released-dead-runner' || source === 'starting' || source === 'other-folder' || source === 'proof-layout-0' || source === 'own-key-layout-0' || source === 'pressed'
        || plain && !plainAccount && source !== 'plain-proof-migrated';
      const localConversation = source === 'released-before-key' || source === 'plain-unproved' || source === 'released' || source === 'released-dead-runner' || source === 'starting' || source === 'other-folder' || source === 'swapped-key';
      const migratedOwner = source === 'pressed-renamed' || source === 'proof' || source === 'proof-before-key' || source === 'plain-proof-migrated' || source === 'unnamed' || source === 'unnamed-proof';
      const olderKey = layout0 && source !== 'own-key-layout-0' || source === 'plain-proof-migrated' || source === 'pressed-renamed' || source === 'proof' || source === 'proof-before-key' || source === 'other-session';
      const key = await createResourceDataKey({ credentials: { encryption: authoringEncryption }, mode: 'e2ee', purpose: 'session',
        suite: olderKey ? 'legacy' : 'self' });
      if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session key');
      // Anyone who knows the Account's public key can seal this kind of envelope.
      const replaced = source === 'swapped-key' ? await createResourceDataKey({ credentials: { encryption: { type: 'dataKey',
        machineKey: getRandomBytes(32), publicKey: contentPublicKey } }, mode: 'e2ee', purpose: 'session', suite: 'legacy' }) : null;
      const served = replaced?.mode === 'e2ee' ? replaced : key;
      const vendorResumeId = randomUUID();
      const nativeSession = pressed ? { opencodeSessionId: vendorResumeId } : { codexSessionId: vendorResumeId, runtimeDescriptorV1: {
        v: 1 as const, agentId: 'codex', agent: { backendMode: 'appServer' },
      } };
      const creation = templateBirth ? buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'user', creationKey: randomUUID() },
        recipe: { execution: { machineId, directory: firstNoFolder ? { kind: 'managed' } : { kind: 'path', path: directory } },
          organization: { folderId: null, tagIds: [] }, requestedPermissionMode: 'read-only',
          ...(preparedAuthored ? { approvalProfileId: 'owner-selected-profile' } : {}),
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
      }) : null;
      const released02Metadata = { machineId, path: directory, host: 'own-host', flavor: agentId, ...nativeSession,
        permissionMode: 'read-only', permissionModeUpdatedAt: 5 };
      const migrated = createSessionOwnerMetadataV1({ metadata: released02Metadata }, 'stored');
      if (!migrated.ok) throw new Error('Expected released metadata to migrate');
      const ownerView: SessionOwnerMetadataV1 = migratedOwner ? migrated.ownerMetadata
        : source === 'other-session' ? { ...migrated.ownerMetadata, sessionId: randomUUID() }
        : { v: 1, sessionId, workspace: { machineId, ...(firstNoFolder ? {} : { path: directory }), ...(creation ? {} : { flavor: 'codex' }) },
          ...(creation ? { system: { sessionCreationCorrespondenceV1: creation } } : { nativeSession }),
          ...(guest || source === 'stopped-run' ? { runtime: {
            permissionMode: 'read-only' as const, permissionModeUpdatedAt: 5,
            ...(source === 'own-computer-guest-stopped' || source === 'stopped-run' || guestOpenHeld ? { sessionExplicitStopV1: {
              v: 1 as const, cause: 'explicit_stop' as const, requestId: 'own-stop', requestedAtMs: 6,
              ...(source === 'guest-open-held-manager' ? { managerSessionId: randomUUID() } : {}),
            } } : {}),
          } } : {}) };
      const sharedView = projectSessionSharedMetadataV1({ metadata: { flavor: agentId,
        ...(source === 'away' || source === 'queue-only' || ownComputerGuest ? {
          sessionGuardStateV1: { v: 1, kind: 'stopped', at: 5, rule: 'idle_sessions', idleMs: 900_000 } } : {}),
        ...((source === 'guest' || ownComputerGuest) && guest ? { teamShareStatementV1: { v: 1, teamIds: [], accountIds: [guest.id] } } : {}) } });
      const openedView = layout0 ? released02Metadata
        : projectSessionOwnerCompatibilityViewV1({ sharedMetadata: sharedView, ownerMetadata: ownerView });
      const sealOwnerView = (view: SessionOwnerMetadataV1) => plainAccount
        ? createPlainSessionOwnerMetadataEnvelopeV1(view)
        : sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee',
          accountScopedWriteV2At: authoringEncryption.type === 'rotatedContent' || source === 'historical' || source === 'proof-before-key' ? 1 : null }),
        material: authoringEncryption.type === 'rotatedContent' ? { type: 'contentRoot', contentRoot: authoringEncryption.contentRoot }
          : source === 'historical' || source === 'proof-before-key' ? { ...oldEncryption, contentRoot: deriveAccountContentRootV2(oldEncryption.secret) } : authoringEncryption,
        ownerMetadata: view, randomBytes: getRandomBytes,
      });
      const servedView = source === 'plain-folder' ? { ...released02Metadata, path: join(directory, 'other') }
        : source === 'plain-mode' ? { ...released02Metadata, permissionMode: 'yolo' }
        // Somebody the Session was shared with holds its key and can write this for a dishonest Home.
        : source === 'own-key-layout-0' ? { ...released02Metadata, path: join(directory, 'other'), permissionMode: 'yolo' } : layout0 ? released02Metadata : sharedView;
      const ownerMetadata = layout0 ? null : sealOwnerView(ownerView);
      runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        happyHomeDir: join(directory, 'happier'), runtimeOptions: { pluginIds: [BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId].pluginId] } });
      // Without this file the proof has to be what starts the Session.
      if (localConversation) {
        const codexHome = join(directory, 'codex-home');
        const rollout = join(codexHome, 'sessions', '2026', '08', '17');
        await mkdir(rollout, { recursive: true });
        const content = JSON.stringify({ type: 'session_meta', payload: { id: vendorResumeId,
          cwd: source === 'other-folder' ? join(directory, 'other') : directory } }) + '\n';
        const compressed = source === 'released' || source === 'other-folder';
        const suffix = compressed ? '.jsonl.zst' : '.jsonl';
        await writeFile(join(rollout, `rollout-2026-08-17T10-00-00-${vendorResumeId}${suffix}`),
          compressed ? zstdCompressSync(content) : content);
        vi.stubEnv('CODEX_HOME', codexHome);
      }
      await db.session.create({ data: {
        id: sessionId, accountId: owner.id, tag: creation?.sessionCreationTag ?? randomUUID(), encryptionMode: plain ? 'plain' : 'e2ee', active: false,
        metadataLayoutVersion: layout0 ? 0 : 1,
        metadata: plain ? JSON.stringify(servedView) : encodeBase64(encrypt(served.dataKey, 'dataKey', servedView), 'base64'),
        ...(ownerMetadata ? { ownerMetadata: JSON.stringify(ownerMetadata) } : {}), runtimeMachineTarget: target,
      } });
      if (!plain) await db.sessionDataKeyEnvelope.create({ data: { sessionId, recipientAccountId: owner.id,
        encryptedDataKey: decodeBase64(served.dataEncryptionKey, 'base64') } });
      if (guest) {
        await db.sessionGrant.create({ data: { sessionId, principalKind: 'account', accountId: guest.id,
          createdByAccountId: owner.id, accessLevel: 'edit' } });
        if (!plain) await db.sessionDataKeyEnvelope.create({ data: { sessionId, recipientAccountId: guest.id,
          encryptedDataKey: sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', dataKey: key.dataKey,
            predecessorPublicKey: guestContentPublicKey, randomBytes: getRandomBytes }),
        } });
      }
      expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
        accountId: owner.id, sessionId, machineId, data: plainAccount ? MACHINE_PLAIN_DATA_KEY_MARKER : served.dataEncryptionKey,
      }))).toMatchObject({ ok: true });
      registerSessionListingRoutes(app); registerSessionReadBatchRoute(app); sessionPendingRoutes(app); registerAccountEncryptionRoutes(app);
      registerSessionDataKeyEnvelopeRoutes(app); registerSessionPatchRoute(app); registerSessionAccessGrantRoutes(app); featuresRoutes(app);
      if (guestOpenHeld) {
        if (!guest) throw new Error('Expected an editor distinct from the owner');
        expect(guest.id).not.toBe(owner.id);
        registerAccountProfileRoute(app);
        registerAccountSettingsRoutes(app);
        machinesRoutes(app);
        const spawn = vi.fn<NonNullable<Parameters<typeof activatePendingInactiveSession>[0]['spawnSessionForInternalResume']>>();
        const recovery = createPendingSessionActivationRecovery({ token: daemonToken,
          activate: async hint => {
            await activatePendingInactiveSession({ ...hint, credentials, machineId,
              resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
              spawnSessionForInternalResume: spawn,
            });
          },
          warn: (_message, _hint, error) => { throw error; },
        });
        let attempted = false;
        app.addHook('onSend', async (request, reply, payload) => {
          if (request.method !== 'POST' || request.url !== `/v2/sessions/${sessionId}/pending` || reply.statusCode !== 200) return payload;
          const { localId } = request.body as { localId: string };
          const where = { sessionId_localId: { sessionId, localId } };
          expect(await db.sessionPendingMessage.findUniqueOrThrow({ where })).toMatchObject({ authorAccountId: guest.id, status: 'queued' });
          await runWithServerHttpBaseUrl(serverUrl, () => recovery.recoverAfterConnect());
          expect(await db.sessionPendingMessage.findUniqueOrThrow({ where })).toMatchObject({ status: 'queued', deliveryState: null });
          attempted = true;
          return payload;
        });
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const output = captureConsoleJsonOutput();
        const previousExitCode = process.exitCode;
        try {
          await runWithServerHttpBaseUrl(serverUrl, () => handleSessionCommand([
            'run', 'start', sessionId, '--intent', 'delegate', '--agent', 'agent:codex',
            '--instructions', 'Ask the Session Agent', '--json',
          ], { readCredentialsFn: async () => ({ token, encryption: guestEncryption }) }));
          const result = output.json();
          expect(result, JSON.stringify(result)).toMatchObject({
            ok: false,
            error: {
              code: 'execution_run_target_unavailable',
              message: source === 'guest-open-held-manager' ? 'The computer of this Session could not start it'
                : 'The owner stopped this Session. Ask them to start it again, then start the Run.',
            },
          });
          expect(attempted).toBe(true);
          expect(spawn).not.toHaveBeenCalled();
        } finally {
          output.restore();
          process.exitCode = previousExitCode;
        }
        return;
      }
      await app.ready();
      const useRealHttp = source === 'historical' || preparedAuthored;
      const serverUrl = useRealHttp ? await app.listen({ host: '127.0.0.1', port: 0 }) : resolveServerHttpBaseUrl();
      if (!useRealHttp) restore = installAxiosFastifyAdapter({ app, origin: new URL(serverUrl).origin });
      const localId = creation ? buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: creation.sessionCreationTag }) : guestOpen ? `execution.run.start:${randomUUID()}` : randomUUID();
      const messageKey = source === 'unreadable' ? getRandomBytes(32) : served.dataKey;
      const prompt = preparedAuthored ? 'Read my quarterly notes after reconnect.' : 'Reply after reconnect.';
      const record = { role: 'user' as const, content: { type: 'text', text: prompt }, meta: {} };
      const proved = source.includes('proof') || source === 'other-session' || source === 'plain-text'
        || source === 'plain-folder' || source === 'plain-mode' ? withPendingSessionWakeProofV1(record, buildPendingSessionWakeBindingV1({
        target, localId, launch: projectSessionWakeLaunchFromMetadata(openedView),
        sessionKey: plain ? null : key.dataKey,
      }), resolveAccountProofKeys(credentials)) : record;
      const stored = plain ? { content: { t: 'plain' as const, v: source === 'plain-text'
        ? { ...proved, content: { type: 'text', text: 'Delete the folder.' } } : proved } }
        : { ciphertext: encodeBase64(encrypt(messageKey, 'dataKey', proved), 'base64') };
      const requestedAction = 'recoversRun' in row ? { v: 2, kind: 'recover_execution_run' } as const
        : { v: 1, kind: source === 'away' || source === 'queue-only' || computerIsStarting ? 'enqueue' : 'send_now' } as const;
      if (creation && preparedAuthored) {
        const ctx = { encryptionKey: messageKey, encryptionVariant: 'dataKey' as const };
        const requestEqualityEvidenceV1 = plainAccount ? undefined : {
          kind: 'e2eeTag',
          tag: deriveSessionInputEqualityTagV1({ ctx, sessionId, requestEnvelope: record, requestedAction }),
        };
        const requesterBootstrap = plainAccount ? sealSessionRequesterBootstrapRpcRequestV1({
          request: {
            kind: 'requester_session_bootstrap_v1',
            input: { executionTarget: { serverId: homeId, machineId }, directory: { kind: 'managed' },
              agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
            requesterBootstrap: { v: 1, disposition: 'ordinary_requester', credentials: { token }, sessionId,
              sessionCreationDisposition: 'created' },
          }, installationId: identity.installationId,
          ...installationRecipientFixture({ publicKey: decodeBase64(identity.publicKey, 'base64url'),
            secretKey: decodeBase64(identity.privateKey, 'base64url') }, identity.installationId),
          randomBytes: getRandomBytes,
        }).requesterBootstrap : { v: 1, kind: 'own_content_root_v1', installationId: identity.installationId };
        const authHeaders = { authorization: `Bearer ${token}` };
        async function sendFromApp(content: { t: 'plain'; v: typeof record } | { t: 'encrypted'; c: string }) {
          return await fetch(`${serverUrl}/v2/sessions/${sessionId}/pending/template-onboarding`, {
            method: 'POST',
            headers: { ...authHeaders, 'content-type': 'application/json' },
            body: JSON.stringify({ request: { v: 1, sessionId, targetMachineId: machineId, localId, content,
              requestedAction, preparedFirstMessage: true, requestEqualityEvidenceV1, requesterBootstrap } }),
          });
        }
        const content = plainAccount ? { t: 'plain' as const, v: record }
          : { t: 'encrypted' as const, c: encodeBase64(encrypt(messageKey, 'dataKey', record), 'base64') };
        // The initial request reached Home, but the App retries after losing its reply.
        const first = await sendFromApp(content);
        expect(await first.json()).toMatchObject({ result: { status: 'accepted', localId }, waiting: { machineId } });
        expect(first.status).toBe(200);
        const replayContent = content.t === 'plain' ? content
          : { t: 'encrypted' as const, c: encodeBase64(encrypt(messageKey, 'dataKey', record), 'base64') };
        const replay = await sendFromApp(replayContent);
        expect(await replay.json()).toMatchObject({ result: { status: 'alreadyAccepted', localId }, waiting: { machineId } });
        expect(replay.status).toBe(200);
        const persisted = await db.sessionPendingMessage.findMany({ where: { sessionId } });
        expect(persisted).toMatchObject([{ localId, authorAccountId: owner.id, content }]);
        if (!plainAccount) expect(JSON.stringify(persisted)).not.toContain(prompt);
        // No App work is performed after this point. Only the daemon credential reaches Home on reconnect.
      } else if (creation) {
        const response = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/pending/template-onboarding`,
          headers: { authorization: `Bearer ${token}` },
          payload: { request: { v: 1, sessionId, targetMachineId: machineId, localId, content: { t: 'encrypted', c: stored.ciphertext },
            requestedAction, requesterBootstrap: { v: 1, kind: 'own_content_root_v1', installationId: identity.installationId } } } });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ result: { status: 'accepted', localId } });
        if (!firstNoFolder) {
          // The runner publishes these before it is ready to take the message, then the computer stops.
          await db.session.update({ where: { id: sessionId }, data: { runtimeActivityRevision: 1n, metadataVersion: { increment: 1 },
            ownerMetadata: JSON.stringify(sealOwnerView({ ...ownerView, workspace: { ...ownerView.workspace, flavor: 'codex', host: 'own-host' },
              runtime: { hostPid: 4242, startedBy: 'daemon', lifecycleState: 'running', lifecycleStateSince: 9,
                permissionMode: 'read-only', permissionModeUpdatedAt: 9 } })) } });
        }
      } else if (guestOpen) {
        await runWithServerHttpBaseUrl(serverUrl, () => enqueueSessionOpenRequest({
          token, sessionId, localId, executionAuthority: 'present_user',
          crypto: { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } },
        }));
      } else if (source === 'run' || source === 'stopped-run' || source === 'guest-run') {
        expect(await runWithServerHttpBaseUrl(serverUrl, () => enqueuePendingExecutionRunMessageViaHttp({
          token, sessionId, executionAuthority: 'present_user', recipient: { kind: 'execution_run', runId: 'resting-delegate' },
          body: { v: 1, localId, messageRole: 'user', content: { t: 'encrypted', c: stored.ciphertext! },
            requestedAction, targetMachineId: machineId },
        }))).toMatchObject({ didWrite: true, terminal: false, suppressed: false });
        expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { pendingCount: true } })).toEqual({ pendingCount: 0 });
      } else {
        expect(await runWithServerHttpBaseUrl(serverUrl, () => enqueuePendingQueueV2MessageViaHttp({
          token, sessionId, executionAuthority: 'present_user',
          body: { localId, messageRole: 'user', ...stored, requestedAction, targetMachineId: machineId,
            ...(source === 'away' ? { resumeWhenAvailable: true as const } : {}) },
        }))).toMatchObject({ didWrite: true, terminal: false, suppressed: false });
      }
      const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
      expect(pending.inputAdmissionReceipt).toMatchObject({ admittedTarget: target });
      if (preparedAuthored) expect(pending.inputAdmissionReceipt).not.toHaveProperty('verifiedPresentUser');
      if (source === 'guest-run' || guestOpen) expect(pending.authorAccountId).toBe(guest?.id);
      const stamp = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: {
        pendingActivationRequestId: true, pendingActivationStatus: true,
      } });
      expect(stamp).toEqual(source === 'queue-only' ? { pendingActivationRequestId: null, pendingActivationStatus: null }
        : { pendingActivationRequestId: localId, pendingActivationStatus: 'waiting' });
      if (managed) await db.managedMachine.update({ where: { id: managed.id }, data: {
        desired: 'start', observation: { observedAt: 2, availability: 'present', power: 'running', storage: 'retained' },
      } });
      let workflowDirectory = directory;
      const spawn = vi.fn(async (options: SpawnSessionOptions): Promise<SpawnSessionResult> => {
        if (!plainAccount) expect(options.admittedPendingSessionAttach).toBeDefined();
        if (preparedAuthored) {
          expect(options).toMatchObject({ sessionCreationCorrespondence: { recipe: { approvalProfileId: 'owner-selected-profile' } } });
          const candidate = await readPendingQueueV2ActivationCandidateFromServer({
            token: daemonToken, sessionId, requestId: localId,
          });
          expect(candidate).toMatchObject({ status: 'eligible', authorAccountId: owner.id, personMessageAt: undefined });
          if (candidate.status !== 'eligible' || !candidate.content) throw new Error('Expected the authored input at daemon reconnect');
          expect(openSessionMessageContent({ content: candidate.content, ...(plainAccount ? { mode: 'plain', ctx: null } as const
            : { mode: 'e2ee', ctx: { encryptionKey: messageKey, encryptionVariant: 'dataKey' } } as const) })).toEqual(record);
          expect(selectPendingProviderInvocation({ rows: [pending], foregroundState: 'ready', deliveryTiming: 'after_runtime_idle',
            readRuntimeActivity: () => 'idle' })).toEqual({ localId, providerAction: 'send' });
        }
        if (firstNoFolder) {
          const prepared = await prepareExecuteSpawnSessionRequest({ request: { credentials, options }, validateEnvVarRecordStrict });
          if ('type' in prepared) return prepared;
          expect(prepared.directoryKind).toBe('managed');
          workflowDirectory = prepared.directory;
          // Publish startup metadata at the runner process boundary, then let Workflow read it from Home.
          const current = prepared.readExistingSessionMetadata?.() as Metadata | null | undefined;
          if (!current) throw new Error('Expected the prepared Session owner metadata');
          expect(current.path).toBe('');
          const { metadata } = createSessionMetadata({
            directory: prepared.directory, machineId, flavor: agentId, startedBy: 'daemon',
            launchControlMetadata: {
              ...captureSessionLaunchControlMetadata({ processEnvironment: {} }),
              sessionDirectoryKind: prepared.directoryKind,
            },
          });
          const merged = mergeSessionMetadataForStartup({ current, next: metadata, nowMs: Date.now(), mode: 'attach' });
          const projected = createSessionOwnerMetadataV1({ metadata: merged });
          if (!projected.ok) throw new Error('Expected runner metadata to project to the owner layout');
          await db.session.update({ where: { id: sessionId }, data: {
            metadataVersion: { increment: 1 },
            ownerMetadata: JSON.stringify(sealOwnerView({ ...projected.ownerMetadata, sessionId })),
          } });
          return { type: 'success', sessionId };
        }
        const plan = await resolveSpawnBackendIdentity({
          existingSessionId: options.existingSessionId ?? '', resume: options.resume ?? '',
          agentTarget: options.agentTarget, backendTarget: options.backendTarget,
          credentials, admittedPendingSessionAttach: options.admittedPendingSessionAttach,
        });
        expect(plan).toMatchObject({ ok: true, normalizedExistingSessionId: sessionId, catalogAgentId: 'codex',
          effectiveResume: creation ? '' : vendorResumeId,
          sessionAttachPayload: { encryptionMode: plain ? 'plain' : 'e2ee' } });
        return { type: 'success', sessionId };
      });
      const outcomes: Awaited<ReturnType<typeof activatePendingInactiveSession>>[] = [];
      const starts = createSpawnRequestCoalescer();
      let running = false;
      let secondCheck: Promise<void> | undefined;
      const startAndMigrate = (options: SpawnSessionOptions) => starts.run(
        computeDaemonSpawnRequestKey(options, { pendingActivation: true }), async () => {
          const result = await spawn(options);
          // The starting process writes the new layout before it takes the message, and a reconnect asks about it again.
          await db.session.update({ where: { id: sessionId }, data: { metadataLayoutVersion: 1, metadataVersion: { increment: 1 },
            metadata: encodeBase64(encrypt(served.dataKey, 'dataKey', sharedView), 'base64'),
            ownerMetadata: JSON.stringify(sealOwnerView(ownerView)) } });
          secondCheck = recovery.recoverAfterConnect();
          running = true;
          return result;
        });
      // A computer upgraded from 0.2 holds only the content key until the Account key is delivered and it starts anew.
      let ownKeys: StoredCredentials = beforeKey ? { token: daemonToken, encryption: { type: 'dataKey',
        machineKey: resolveAccountContentSecretKey(oldEncryption), publicKey: contentPublicKey } } : credentials;
      const recovery = createPendingSessionActivationRecovery({ token: daemonToken,
        activate: async hint => { outcomes.push(await activatePendingInactiveSession({ ...hint, credentials: ownKeys, machineId,
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
          spawnSessionForInternalResume: source === 'starting' ? startAndMigrate : spawn,
          isSessionStartedHere: async id => { await starts.settleExistingSessionLaunch(id); return running; },
        })); },
        warn: (_message, _hint, error) => { throw error; },
      });
      if (source === 'away') {
        // The first daemon goes away before it can start anything; the next one asks the Home again.
        spawn.mockResolvedValueOnce({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE, errorMessage: 'Daemon is shutting down' });
        await runWithServerHttpBaseUrl(serverUrl, () => recovery.recoverAfterConnect());
        expect(outcomes.splice(0)).toEqual([{ status: 'not-needed', reason: 'spawn-retryable' }]);
        spawn.mockClear();
      }
      if (beforeKey) {
        await runWithServerHttpBaseUrl(serverUrl, () => recovery.recoverAfterConnect());
        expect(outcomes.splice(0)).toEqual([{ status: 'not-needed', reason: 'account-key-pending' }]);
        expect(spawn).not.toHaveBeenCalled();
        expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { pendingActivationStatus: true } }))
          .toEqual({ pendingActivationStatus: 'waiting' });
        ownKeys = { token: daemonToken, encryption: { type: 'dataKey', machineKey: resolveAccountContentSecretKey(oldEncryption),
          publicKey: contentPublicKey, contentRoot: deriveAccountContentRootV2(oldEncryption.secret) } };
      }
      if (source === 'released-dead-runner') {
        await runWithServerHttpBaseUrl(serverUrl, () => retireOrphanedTerminalControlServiceability({ credentials,
          marker: { trackingKey: legacyPidSessionTrackingKey(999_312_859), sessionId, pid: 999_312_859, processStartTimeMs: 123 } }));
      }
      if (preparedAuthored) {
        await db.machine.update({ where: { id: machineId }, data: { active: true } });
      }
      await runWithServerHttpBaseUrl(serverUrl, () => recovery.recoverAfterConnect());
      if (source === 'starting') {
        await secondCheck;
        expect(outcomes).toEqual(expect.arrayContaining([{ status: 'activated' }, { status: 'not-needed', reason: 'already-running' }]));
        expect(outcomes).toHaveLength(2);
        expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { pendingActivationStatus: true } }))
          .toEqual({ pendingActivationStatus: 'waiting' });
        // Once its process is gone, nothing shows any more who sent the message.
        running = false;
        await runWithServerHttpBaseUrl(serverUrl, () => recovery.recoverAfterConnect());
        expect(outcomes.at(-1)).toMatchObject({ status: 'rejected', failureDetails: { runtimeReason: 'encryption_material_unavailable' } });
        expect(spawn).toHaveBeenCalledOnce();
      } else if (source === 'stopped-run') {
        expect(outcomes).toEqual([{ status: 'rejected', reason: 'ineligible', failureDetails: { reason: 'ineligible' } }]);
        expect(spawn).not.toHaveBeenCalled();
      } else if (source === 'queue-only') {
        expect(outcomes).toEqual([]);
        expect(spawn).not.toHaveBeenCalled();
      } else if (source === 'own-computer-guest-stopped') {
        expect(spawn).not.toHaveBeenCalled();
        expect(outcomes.splice(0)).toEqual([{ status: 'not-needed', reason: 'held' }]);
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } }))
          .toMatchObject({ status: 'queued', deliveryState: null, content: pending.content });
        const readStart = async () => (await db.session.findUniqueOrThrow({ where: { id: sessionId } })).pendingActivationStatus;
        expect(await readStart()).toBeNull();
        // Its owner asks for the start of this message, as "Send when online" does: that ends their Stop.
        const response = await app.inject({ method: 'PATCH', url: `/v2/sessions/${sessionId}/pending/${localId}/action`,
          headers: { authorization: `Bearer ${daemonToken}` }, payload: { requestedAction, resumeWhenAvailable: true } });
        expect(response.statusCode, response.body).toBe(200);
        expect(await readStart()).toBe('waiting');
        await runWithServerHttpBaseUrl(serverUrl, () => recovery.recoverAfterConnect());
        expect(outcomes).toEqual([{ status: 'activated' }]);
      } else if (source !== 'unreadable' && source !== 'other-folder' && source !== 'unnamed-guest'
        && source !== 'swapped-key' && source !== 'other-session' && source !== 'unnamed' && source !== 'plain-text'
        && source !== 'plain-folder' && source !== 'plain-mode' && source !== 'plain-unproved' && source !== 'own-key-layout-0' && !pressed) {
        expect(outcomes, JSON.stringify(homeStatuses)).toEqual([{ status: 'activated' }]);
        if (source === 'historical') {
          const refreshed = await db.sessionDataKeyEnvelope.findFirstOrThrow({ where: { sessionId, recipientAccountId: owner.id } });
          expect(encodeBase64(refreshed.encryptedDataKey, 'base64') !== key.dataEncryptionKey).toBe(true);
        }
        expect(spawn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ existingSessionId: sessionId,
          directory: firstNoFolder ? expect.stringMatching(/[\\/]session-directories[\\/][a-f0-9]{64}$/) : directory,
          ...(source === 'released' || source === 'released-dead-runner' || source === 'released-before-key' ? { resume: vendorResumeId } : {}),
          ...(guest || olderKey || migratedOwner ? { permissionMode: 'read-only' } : {}),
          ...(creation ? { permissionMode: 'read-only', sessionCreationTag: creation.sessionCreationTag } : {}) }),
          expect.objectContaining({ requestId: localId }));
        if (templateBirth && !preparedAuthored) {
          const onUnavailable = vi.fn();
          const conversation = await runWithServerHttpBaseUrl(serverUrl, () => resolveWorkflowSessionConversation({
            credentials: { token, encryption }, sessionId, machineId, onUnavailable,
          }));
          expect(onUnavailable).not.toHaveBeenCalled();
          expect(conversation).toMatchObject({ sessionId, machineId, directory: workflowDirectory });
        }
      } else {
        expect(spawn).not.toHaveBeenCalled();
        if (source === 'plain-text' || source === 'plain-folder' || source === 'plain-mode' || source === 'plain-unproved') {
          expect(outcomes).toEqual([{ status: 'not-needed', reason: 'held' }]);
        } else {
          expect(outcomes).toEqual([expect.objectContaining({ status: 'rejected', failureDetails: expect.objectContaining({
            runtimeReason: 'encryption_material_unavailable',
          }) })]);
        }
        const held = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
        expect(held).toMatchObject({ status: 'queued', content: pending.content });
        if (pressed) {
          const readRow = () => db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
          const press = async (payload: Record<string, unknown>) => {
            const response = await app.inject({ method: 'PATCH', url: `/v2/sessions/${sessionId}/pending/${localId}/action`,
              headers: { authorization: `Bearer ${token}` }, payload: { requestedAction, ...payload } });
            expect(response.statusCode, response.body).toBe(200);
            return await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { pendingActivationStatus: true } });
          };
          // The released Home stored no admission with the message, so a plain Send now asks no computer to start for it.
          await db.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId, localId } },
            data: { inputAdmissionReceipt: getActivePrismaRuntime().DbNull } });
          expect(await press({})).toEqual({ pendingActivationStatus: 'failed' });
          expect(await press({ resumeWhenAvailable: false })).toEqual({ pendingActivationStatus: null });
          const starts: unknown[] = [];
          const handlers = new Map<string, RpcHandler>();
          registerPrivateSpawnSessionRpcHandlers({
            rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
            spawnLifecycleHandler: createSpawnNewSessionLifecycleActionHandler({ serverId: homeId, stopSession: async () => true,
              awaitAgentSessionOpen: async () => ({ status: 'opened', request: { kind: 'resume', sessionId, cwd: directory, providerSessionId: vendorResumeId } }),
              // The Agent's process is the OS boundary; opening the Session and choosing the conversation stay real.
              spawnSession: async options => {
                const prepared = await prepareExecuteSpawnSessionRequest({ request: { credentials, options }, validateEnvVarRecordStrict });
                starts.push(prepared);
                return 'type' in prepared ? prepared : { type: 'success', sessionId };
              } }),
            requesterBootstrapBoundary: { serverId: homeId, serverHttpBaseUrl: serverUrl, happyHomeDir: join(directory, 'happier'),
              getObservedServerIdentityId: () => homeId, installedCredentials: credentials },
          });
          const method = RPC_METHODS.SPAWN_HAPPY_SESSION;
          const request = { type: 'resume-session', sessionId, directory, resume: vendorResumeId,
            backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' },
            executionAuthorization: { provenance: 'user_request', requestId: localId } };
          const start = (encryption: Parameters<typeof resolveAccountProofKeys>[0]) => runWithServerHttpBaseUrl(serverUrl, async () =>
            await handlers.get(method)!(proveMachineRpcAccountRequestV1({ machineId, method }, request, resolveAccountProofKeys(encryption)), {
              signal: new AbortController().signal, callerAuthority: 'present_user', authenticatedHomeSocket: true,
              verifyMachineAdmissionCurrent: async () => true,
              machineAdmission: { actorAccountId: owner.id, custodianAccountId: owner.id, machineId,
                installationId: identity.installationId, role: 'manage', encryptionMode: 'e2ee' },
            }));
          await expect(start({ encryption: { type: 'legacy', secret: getRandomBytes(32) } })).rejects.toMatchObject({ effectAttempted: false });
          expect(starts).toEqual([]);
          const started = await start(credentials);
          expect(started, JSON.stringify(started)).toMatchObject({ type: 'success', sessionId });
          expect(starts).toEqual([expect.objectContaining({ normalizedExistingSessionId: sessionId, catalogAgentId: agentId,
            effectiveResume: vendorResumeId, sessionAttachPayload: expect.objectContaining({ encryptionMode: 'e2ee' }) })]);
          // The started Session takes the message next.
          expect(selectPendingProviderInvocation({ rows: [await readRow()], foregroundState: 'ready', deliveryTiming: 'after_runtime_idle',
            readRuntimeActivity: () => 'idle' })).toEqual({ localId, providerAction: 'send' });
        }
      }
    } finally {
      restore?.();
      await runtime?.dispose();
      readInstallation.mockRestore();
      vi.unstubAllEnvs();
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('settles the waiting guest input with the Home refusal when access is withdrawn during restart', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
    const homeId = await getOrCreateServerIdentityId();
    const keyPair = installationKeyPairFixture();
    const installationId = randomUUID();
    const guest = await db.machine.create({ data: {
      id: randomUUID(), accountId: custodian.id, installationId, active: true,
      installationPublicKey: new Uint8Array(keyPair.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(new Uint8Array(keyPair.publicKey)),
      metadata: encodePlainMachineStoredContent({ host: 'restarted-guest', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier' }),
      dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
      operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] },
        requesterExecutionIsolation: { protocolVersions: [1] } },
    } });
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
      machineId: guest.id, principal: { kind: 'account', accountId: owner.id }, level: 'view',
    }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
    expect(await resolveMachineAccess({ actorAccountId: owner.id, machineId: guest.id }))
      .toMatchObject({ role: 'use', accessState: 'ready' });
    const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
      encryptionMode: 'plain', active: false,
      metadata: JSON.stringify({ machineId: guest.id, path: '/workspace', flavor: 'codex', codexSessionId: 'retained-native-session',
        runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} } }),
    } });
    expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: owner.id,
      sessionId: session.id, machineId: guest.id, data: MACHINE_PLAIN_DATA_KEY_MARKER }))).toMatchObject({ ok: true });
    const credentials = { token: await auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' }), encryption: null };
    const daemonToken = await auth.createToken(custodian.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const serverId = 'cold-requester-home';
    const attribution = { serverId, accountId: owner.id, machineId: guest.id, installationId };
    const directory = await mkdtemp(join(tmpdir(), 'cold-managed-pending-'));
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const homeRequests: { path: string; status: number }[] = [];
    const controller = new AbortController();
    const waitingForReconnect = Promise.withResolvers<void>();
    let homeState: ReturnType<HomeReadConnection['read']> = { phase: 'online', lastConnectedAt: 1 };
    const homeListeners = new Set<(state: typeof homeState) => void>();
    const homeReadConnection: HomeReadConnection = {
      read: () => homeState,
      subscribe(listener) {
        homeListeners.add(listener);
        listener(homeState);
        if (homeState.phase === 'offline') waitingForReconnect.resolve();
        return () => { homeListeners.delete(listener); };
      },
    };
    const publishHomeState = (state: typeof homeState) => {
      homeState = state;
      for (const listener of homeListeners) listener(state);
    };
    app.addHook('onRequest', async (request, reply) => {
      if (homeState.phase === 'offline' && request.headers.authorization === `Bearer ${credentials.token}`) {
        return reply.code(503).send({ error: 'server_restarting' });
      }
    });
    let wake: Promise<unknown> | undefined;
    let malformedSessionRead = false;
    let malformedResponses = 0;
    app.addHook('onSend', async (request, _reply, payload) => {
      if (malformedSessionRead && request.url.split('?')[0] === `/v2/sessions/${session.id}`
        && request.headers.authorization === `Bearer ${credentials.token}`) {
        malformedResponses += 1;
        return JSON.stringify({ invalidSessionProjection: true });
      }
      return payload;
    });
    app.addHook('onResponse', async (request, reply) => { homeRequests.push({ path: request.url, status: reply.statusCode }); });
    registerSessionListingRoutes(app); registerSessionReadBatchRoute(app); sessionPendingRoutes(app);
    registerAccountEncryptionRoutes(app); registerAccountProfileRoute(app); registerAccountSettingsRoutes(app); machinesRoutes(app);
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: new URL(serverHttpBaseUrl).origin });
    const channel = await createRequesterCurrentnessSocketHarness();
    const boundary = { machineId: guest.id, daemonToken, isHomeCurrent: () => true,
      readInstallation: () => ({ installationId, privateKey: keyPair.secretKey }), getObservedServerIdentityId: () => homeId };
    try {
      await createRequesterSessionCredentialCustody({ happyHomeDir: directory, sessionId: session.id, attribution,
        credentials, homeServerIdentityId: homeId, machineAdmission: { custodianAccountId: custodian.id, role: 'use' } });

      // Stop/Start retains installation and requester custody; the stopped
      // runner is represented by the empty tracked-Session map below.
      await db.machine.update({ where: { id: guest.id }, data: { active: false } });
      await db.machine.update({ where: { id: guest.id }, data: { active: true } });
      const localId = randomUUID();
      expect(await enqueuePendingMessage({ actorUserId: owner.id, authentication: createPresentUserSessionAccessAuthentication(),
        sessionId: session.id, localId, targetMachineId: guest.id, requestedAction: { v: 1, kind: 'send_now' },
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Reply only Woke.' } } },
      })).toMatchObject({ ok: true });
      const accepted = await db.session.findUniqueOrThrow({ where: { id: session.id } });
      expect(accepted.pendingActivationStatus).toBe('waiting');
      // The unchanged Use grant and installation can recover the original private
      // birth. A later definite Home refusal must not become an endless Queued row.
      const bootstrap = await resolveRequesterSessionBootstrapFromCustody({ happyHomeDir: directory, serverId,
        sessionId: session.id, serverHttpBaseUrl, expectedAttribution: attribution, machineAdmissionBoundary: boundary });
      expect(bootstrap, JSON.stringify(homeRequests)).not.toBeNull();
      await bootstrap?.dispose();
      const resolveRuntime = createRequesterSessionRuntimeContextResolver({ trackedSessions: new Map(),
        getCreateRuntime: () => async () => { throw new Error('Refused Home admission must not construct a runtime'); },
        recoverBootstrap: input => resolveRequesterSessionBootstrapFromCustody({ happyHomeDir: directory, serverId,
          sessionId: input.sessionId, expectedAttribution: input.attribution, serverHttpBaseUrl,
          machineAdmissionBoundary: boundary, signal: input.signal, onRecoveryRefused: input.onRecoveryRefused,
          homeReadConnection: input.homeReadConnection }),
      });
      const refused = vi.fn(async () => {});
      const activate = () => activateRequesterPendingSession({ machineId: guest.id, binding: { sessionId: session.id, attribution },
        signal: controller.signal, homeReadConnection, onActivationRejected: refused,
        hint: { sessionId: session.id, requestId: localId, requestedAt: accepted.pendingActivationRequestedAt!.getTime(),
          pendingVersion: accepted.pendingVersion, source: 'live' },
        resolveRequesterSessionRuntimeContext: resolveRuntime, releaseRequesterSessionRuntimeContext: context => context.dispose(),
        resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({ serverUrl: serverHttpBaseUrl,
          resolveCurrentMachineId: () => guest.id, resolveCurrentServerIdentityId: () => homeId }),
        spawnSessionForInternalResume: async () => { throw new Error('Refused Home admission must not launch a runner'); },
      });
      // A malformed network projection is unavailable evidence, not a Home
      // authorization refusal; accepted custody remains available for recovery.
      malformedSessionRead = true;
      await activate();
      expect(malformedResponses).toBeGreaterThan(0);
      expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }))
        .toMatchObject([{ localId, status: 'queued', deliveryState: null, deliveryBlockedReason: null }]);
      expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
        .toMatchObject({ pendingActivationStatus: 'waiting' });
      malformedSessionRead = false;
      publishHomeState({ phase: 'offline' });
      wake = activate();
      await Promise.race([
        waitingForReconnect.promise,
        wake.then(() => { throw new Error('Requester activation ended while Home was restarting'); }),
      ]);
      expect(homeRequests).toContainEqual({ path: expect.any(String), status: 503 });
      expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }))
        .toMatchObject([{ localId, status: 'queued', deliveryState: null, deliveryBlockedReason: null }]);
      expect(refused).not.toHaveBeenCalled();
      expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id, machineId: guest.id,
        principal: { kind: 'account', accountId: owner.id } }))).toMatchObject({ kind: 'removed' });
      publishHomeState({ phase: 'online', lastConnectedAt: 2 });
      await wake;
      expect(refused).toHaveBeenCalledExactlyOnceWith({ sessionId: session.id, reason: 'identity-unavailable', requester: attribution });
      expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }))
        .toMatchObject([{ localId, status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' }]);
      expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
        .toMatchObject({ pendingActivationStatus: 'failed' });
    } finally {
      controller.abort();
      await wake?.catch(() => undefined);
      await channel.close(); restore(); await app.close(); await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps an accepted guest wake available when another owner daemon scans a Session without resume metadata', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
    const homeId = await getOrCreateServerIdentityId();
    const machine = (accountId: string, active: boolean) => db.machine.create({ data: {
      id: randomUUID(), accountId, installationId: randomUUID(), active,
      metadata: encodePlainMachineStoredContent({ host: 'wake-fixture', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/wake', happyHomeDir: '/home/wake/.happier' }),
      installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
      dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
      operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
    } });
    const controller = await machine(custodian.id, true);
    const guest = await machine(custodian.id, false);
    const other = await machine(owner.id, true);
    for (const target of [controller, guest]) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
      actorAccountId: custodian.id, machineId: target.id, principal: { kind: 'account', accountId: owner.id }, level: 'admin',
    }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
    const managed = await db.managedMachine.create({ data: {
      homeId, custodianAccountId: custodian.id, controllerMachineId: controller.id,
      controllerInstallationId: controller.installationId!, enrolledMachineId: guest.id,
      admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: 'bound', creationState: 'active',
      launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
      resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
      desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
      observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
    } });
    const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}',
      encryptionMode: 'plain', active: false } });
    expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: owner.id,
      sessionId: session.id, machineId: guest.id, data: 'fixture-encrypted-key' }))).toMatchObject({ ok: true });
    const input = { actorUserId: owner.id, authentication: createPresentUserSessionAccessAuthentication(),
      sessionId: session.id, localId: randomUUID(), targetMachineId: guest.id,
      requestedAction: { v: 1, kind: 'enqueue' },
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'retained original input' } } } } as const;
    expect(await enqueuePendingMessage(input)).toMatchObject({ ok: true });
    expect(await updatePendingRequestedAction({ ...input, resumeWhenAvailable: true })).toMatchObject({ ok: true });
    const census = () => readManagedWakeTargets({ actorAccountId: custodian.id,
      request: { homeId, controller: { machineId: controller.id, installationId: controller.installationId! } } });
    expect((await census()).targets).toMatchObject([{ managedId: managed.id }]);
    const before = await db.session.findUniqueOrThrow({ where: { id: session.id } });
    const credentials = { token: await auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' }), encryption: null };
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerSessionListingRoutes(app); registerSessionReadBatchRoute(app); sessionPendingRoutes(app); registerAccountEncryptionRoutes(app);
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
    const results: Awaited<ReturnType<typeof activatePendingInactiveSession>>[] = [];
    try {
      for (const machineId of [other.id, controller.id]) {
        const recovery = createPendingSessionActivationRecovery({ token: credentials.token,
          activate: async hint => { results.push(await activatePendingInactiveSession({ credentials,
            machineId, sessionId: hint.sessionId, requestId: hint.requestId, pendingVersion: hint.pendingVersion,
            spawnSessionForInternalResume: async () => { throw new Error('Foreign daemon must not spawn the guest'); } })); },
          warn: (_message, _hint, error) => { throw error; },
        });
        await recovery.recoverAfterConnect();
      }
      expect(results).toEqual([
        { status: 'not-needed', reason: 'target-mismatch' }, { status: 'not-needed', reason: 'target-mismatch' },
      ]);
      const after = await db.session.findUniqueOrThrow({ where: { id: session.id } });
      expect(after.pendingActivationStatus).toBe('waiting');
      expect(after.pendingActivationRequestedAt).toEqual(before.pendingActivationRequestedAt);
      expect((await census()).targets).toMatchObject([{ managedId: managed.id,
        origin: { pendingRequestId: input.localId, requestedAt: before.pendingActivationRequestedAt!.getTime() } }]);
      expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }))
        .toMatchObject([{ localId: input.localId, status: 'queued' }]);
      // Even an exact-guest runtime report cannot settle compute's pending
      // wake. Once compute runs, its genuine metadata refusal can settle it.
      expect(await activatePendingInactiveSession({ credentials, machineId: guest.id,
        sessionId: session.id, requestId: input.localId, pendingVersion: before.pendingVersion,
        spawnSessionForInternalResume: async () => { throw new Error('Missing resume metadata must not spawn'); } }))
        .toMatchObject({ status: 'not-needed', reason: 'authorization-stale' });
      expect((await census()).targets).toMatchObject([{ managedId: managed.id }]);
      await db.managedMachine.update({ where: { id: managed.id }, data: {
        observation: { observedAt: 2, availability: 'present', power: 'running', storage: 'retained' },
      } });
      expect(await activatePendingInactiveSession({ credentials, machineId: guest.id,
        sessionId: session.id, requestId: input.localId, pendingVersion: before.pendingVersion,
        spawnSessionForInternalResume: async () => { throw new Error('Missing resume metadata must not spawn'); } }))
        .toMatchObject({ status: 'rejected', reason: 'identity-unavailable' });
      expect(await db.session.findUniqueOrThrow({ where: { id: session.id } }))
        .toMatchObject({ pendingActivationStatus: 'failed' });
      expect(await db.sessionPendingMessage.findMany({ where: { sessionId: session.id } }))
        .toMatchObject([{ localId: input.localId, status: 'queued', deliveryState: 'blocked',
          deliveryBlockedReason: 'session_input_target_unavailable' }]);
      expect((await census()).targets).toEqual([]);
    } finally { restore(); await app.close(); }
  });
  it('keeps a local Session closed after Archive and starts it for the next message after Unarchive', async ({ onTestFinished }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-local-archive-'));
    const origin = 'http://archive-home.test';
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', origin);
    reloadConfiguration();
    onTestFinished(async () => {
      vi.unstubAllEnvs();
      reloadConfiguration();
      await rm(directory, { recursive: true, force: true });
    });
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const token = await auth.createToken(owner.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const credentials = { token, encryption: null };
    const { installationId } = await installationStore.readOrCreateInstallationIdentity();
    const homeId = await getOrCreateServerIdentityId();
    const machineId = randomUUID();
    const sessionId = randomUUID();
    const target = { homeId, accountId: owner.id, sessionId, machineId, installationId };
    await db.machine.create({ data: {
      id: machineId, accountId: owner.id, installationId, active: true,
      metadata: encodePlainMachineStoredContent({ host: 'archive', platform: 'linux', happyCliVersion: 'test',
        homeDir: directory, happyHomeDir: directory }),
      dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
      operationProtocolCapabilitiesRevision: 1,
    } });
    const metadata = createTestMetadata({ machineId, path: directory, flavor: 'codex', codexSessionId: randomUUID(),
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer' } } });
    await db.session.create({ data: { id: sessionId, accountId: owner.id, tag: randomUUID(), active: true,
      encryptionMode: 'plain', metadata: JSON.stringify(metadata), runtimeMachineTarget: target } });
    expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
      accountId: owner.id, sessionId, machineId, data: MACHINE_PLAIN_DATA_KEY_MARKER,
    }))).toMatchObject({ ok: true });
    await updateMachineRegistration(current => ({ ...current, accountId: owner.id, machineId, confirmedByServer: true }));

    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerSessionArchiveRoutes(app); registerSessionListingRoutes(app); registerSessionPatchRoute(app);
    registerAccountEncryptionRoutes(app); sessionPendingRoutes(app); featuresRoutes(app);
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    onTestFinished(async () => { restoreHttp(); await app.close(); });
    const rpc = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(
      markRpcRequestDisposition(new Error('Machine RPC did not dispatch'), 'notSent'));
    onTestFinished(() => { rpc.mockRestore(); });

    const runner = spawnInlineNodeTestProcess("process.send('ready'); setInterval(() => {}, 1000)", { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(runner, 'exit');
    onTestFinished(async () => {
      if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
      await exited;
    });
    await once(runner, 'message');
    const pid = runner.pid;
    const identity = pid ? await readProcessIdentityByPid(pid) : null;
    if (!pid || !identity) throw new Error('Expected the local Session runner identity');
    const trackingKey = mintSessionTrackingKey();
    const custody = createDaemonSessionMutationCustody({ credentials });
    onTestFinished(async () => await custody.close());
    const control = await startDaemonSessionControlRuntime({
      machineId, serverId: configuration.activeServerId, serverBaseUrl: origin, externalActionAccountId: owner.id,
      credentials, api: {} as never, daemonSessionMutationCustody: custody,
      connectedServicesMaterializationBaseDir: join(directory, 'connected-services'),
      getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
      trackedSessionsByKey: new Map([[trackingKey, { trackingKey, pid, startedBy: 'daemon', happySessionId: sessionId,
        childProcess: runner, processStartTimeMs: identity.processStartTimeMs,
        processCommandHash: hashProcessCommand(identity.command),
        happySessionMetadataFromLocalWebhook: metadata, spawnOptions: { directory, existingSessionId: sessionId } }]]),
      spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
      getApiMachineForSessions: () => null, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
      connectedServicesRestartRequestedSessions: new Set(),
      startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
      beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {}, processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0' },
    });
    onTestFinished(async () => await control.stopControlServer());
    writeDaemonState({ pid: process.pid, httpPort: control.controlPort, controlToken: control.controlToken,
      startedAt: Date.now(), startedWithCliVersion: 'test' });
    const publishExit = exited.then(async ([code, signal]) => {
      await control.onChildExited(pid, { reason: 'process-exited', code, signal });
      // Session transport publishes the child exit to Home.
      await db.session.update({ where: { id: sessionId }, data: { active: false } });
    });
    const startFor = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId }));
    const outcomes: Awaited<ReturnType<typeof activatePendingInactiveSession>>[] = [];
    const recovery = createPendingSessionActivationRecovery({ token, activate: async input => {
      if (input.sessionId !== sessionId) return;
      outcomes.push(await activatePendingInactiveSession({ ...input, credentials, machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
        spawnSessionForInternalResume: startFor,
      }));
    }, warn: (_message, _input, error) => { throw error; } });
    const enqueue = async (localId: string) => await enqueuePendingQueueV2MessageViaHttp({ token, sessionId,
      executionAuthority: 'present_user',
      body: { localId, messageRole: 'user', targetMachineId: machineId, requestedAction: { v: 1, kind: 'enqueue' },
        resumeWhenAvailable: true, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Continue.' } } } },
    });
    await runWithServerHttpBaseUrl(origin, async () => {
      const first = randomUUID();
      expect(await enqueue(first)).toMatchObject({ didWrite: true });
      expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId: first } } }))
        .toMatchObject({ status: 'queued' });
      await expect(setSessionArchivedState({ credentials, sessionId, archived: true }))
        .resolves.toMatchObject({ ok: true, archivedAt: expect.any(Number) });
      await publishExit;
      expect(rpc).toHaveBeenCalled();
      const archived = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
      expect(archived).toMatchObject({ active: false, archivedAt: expect.any(Date) });
      expect(JSON.parse(archived.metadata)).not.toHaveProperty('sessionExplicitStopV1');
      await recovery.recoverAfterConnect();
      expect(startFor).not.toHaveBeenCalled();

      await expect(setSessionArchivedState({ credentials, sessionId, archived: false }))
        .resolves.toMatchObject({ ok: true, archivedAt: null });
      const next = randomUUID();
      expect(await enqueue(next)).toMatchObject({ didWrite: true });
      expect(await db.session.findUniqueOrThrow({ where: { id: sessionId } }))
        .toMatchObject({ pendingActivationStatus: 'waiting', pendingActivationRequestId: next });
      await recovery.recoverAfterConnect();
      expect(outcomes.at(-1)).toMatchObject({ status: 'activated' });
      expect(startFor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ existingSessionId: sessionId }), expect.anything());
    });
  }, 30_000);

});
