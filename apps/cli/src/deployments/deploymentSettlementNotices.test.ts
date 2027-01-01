import axios from 'axios';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { randomBytes } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, readOwnedNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { readArtifactMutationKind, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { runDeploymentBackupV1 } from '@happier-dev/deployments';
import { createActionExecutor } from '@happier-dev/protocol';
import { DeploymentRollbackInputV1Schema } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createCliInboxReadAction } from '@/session/actions/inboxActions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { publishBackupFreshnessNotices } from './backups/freshness';
import { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { DeploymentBackupTargetV1Schema, DeploymentPreMigrationBackupV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { deploymentNoticeMigrationRecoveryChoices } from './deploymentNoticeRecovery';
import { createBackupSettlementNotices, createDeploymentSettlementNotices, readEnvironmentAlertDeliveryForHost } from './deploymentSettlementNotices';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createOwnServerDeploymentTargetForHost, type OwnServerDeploymentRequest,
  type OwnServerDeploymentTargetHostInput } from './targets/ownServer/ownServerDeploymentTarget';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { PushNotificationClient } from '@/api/pushNotifications';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { createOwnServerEnvironmentConfigurationV1, OwnServerDeploymentInputBasisV1Schema } from '@happier-dev/deployments/contracts/v1';
import { logger } from '@/ui/logger';
import { readDeploymentNoticeHistory } from './deploymentNoticeRecovery';
import { readDeploymentNoticeMachineLabels } from './deploymentNoticeLabels';
import { readOwnServerDeploymentReceiptHistoryForHost } from './readReceiptForHost';
import { prepareRollbackForHost } from './prepareRollbackForHost';
import { MIGRATION_STEP } from './targets/ownServer/migration';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

const plainMachineRow = (id: string, displayName: string) => ({ id, active: true, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
  revokedAt: null, replacedByMachineId: null, managedMachineRef: null, dataEncryptionKey: null,
  metadata: createMachineContentCodec({ encryptionMode: 'plain' }).encodeStored({ host: displayName, displayName, platform: 'linux',
    happyCliVersion: 'test', homeDir: '/home/production', happyHomeDir: '/home/production/.happier' }) });

describe('settlement notice admission and arrival cost', () => {
  it('retains code-only causes when optional notice history and machine labels cannot be read', async () => {
    const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    const receipt = createDeploymentReceiptDetailV1();
    expect(await readDeploymentNoticeHistory((async function* () { yield receipt; })())).toEqual([receipt]);
    expect(await readDeploymentNoticeHistory((async function* () {
      throw Object.assign(new TypeError('PRIVATE-HISTORY'), { code: 'ECONNRESET', token: 'PRIVATE-TOKEN' });
    })())).toEqual([]);
    vi.spyOn(axios, 'get').mockRejectedValue(new RangeError('PRIVATE-MACHINE'));
    expect(await readDeploymentNoticeMachineLabels({ token: 'notice-token', credentials: { token: 'notice-token', encryption: null },
      serverHttpBaseUrl: 'http://notice-machines.test', machineIds: ['machine-a'] })).toEqual(new Map());
    expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      failureCause: { phase: 'deployment.notice.history', errorCode: 'ECONNRESET', httpStatus: null, errorClass: 'TypeError' },
    }));
    expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      failureCause: { phase: 'deployment.notice.machine_labels', errorCode: null, httpStatus: null, errorClass: 'Error' },
    }));
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('PRIVATE-');
  });

  it('retains a local cause when alert selection falls back without changing its public shape', async () => {
    const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) });
    vi.spyOn(axios, 'post').mockRejectedValue(new TypeError('PRIVATE-SOURCE'));
    expect(await readEnvironmentAlertDeliveryForHost({ credentials: { token: 'notice-token', encryption: null },
      serverHttpBaseUrl: 'http://notice-source.test' }, 'environment', new AbortController().signal))
      .toEqual({ kind: 'unavailable', code: 'content_unavailable' });
    expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      failureCause: { phase: 'deployment.notice.alert_selection', errorCode: null, httpStatus: null, errorClass: 'TypeError' },
    }));
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('PRIVATE-');
  });

  it('captures a paused saved Environment source as paused rather than legacy delivery absence', async () => {
    const credentials = { token: 'header.eyJzdWIiOiJvd25lciJ9.signature', encryption: null };
    const environmentId = 'production';
    const eventRef = HEALTH_CHECK_EVENT_REFS_V1.failed;
    const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
    const binding = { v: 1 as const, automationId: 'saved-health', triggerId, triggerRevision: 0,
      triggerKind: 'pluginEvent' as const, eventRef,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05') };
    const source = AutomationDefinitionDetailSchema.parse({ id: binding.automationId, name: 'Saved health',
      description: null, enabled: true, targetType: null, existingSessionId: null, templateVersion: 1,
      lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
      observationOnly: { kind: 'observationOnly', templateVersion: 1 }, triggers: [{ id: triggerId, revision: 0,
        enabled: false, createdAt: 1, updatedAt: 1, kind: 'pluginEvent', eventRef,
        sourceSelectorId: binding.sourceSelectorId, sourceContractVersion: 1,
        observation: { kind: 'checkpointedPull', watcher: { machineId: 'observer', machineInstallationId: 'observer-installation',
          pluginId: eventRef.pluginId, materializationId: 'services' } }, sourceStatus: null, sourceCatalogStatus: null,
        triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ binding, mode: 'plain',
          definition: { v: 1, sourceInstanceId: createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId }),
            sourceConfig: { v: 1, subject: { kind: 'environment', environmentId }, checks: [{ checkId: 'tcp',
              kind: { pluginId: eventRef.pluginId, localId: 'tcp' }, binding: { kind: 'healthCheck' },
              config: { host: 'localhost', port: 5432 }, periodMs: 60000, consecutiveFailuresBeforeAlerting: 1 }],
              alerts: { channels: [{ channelId: 'saved-channel' }], phases: ['open', 'recovered'] } },
            displayLabel: 'Saved health', filter: null, maximumObservationAgeMs: null } })) }],
    });
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { automations: [source], nextCursor: null } });
    expect(await readEnvironmentAlertDeliveryForHost({ credentials, serverHttpBaseUrl: 'http://backup-health.test' },
      environmentId, new AbortController().signal)).toEqual({ kind: 'paused' });
  });
  it.each([
    ['settled deployments and backups', 'plain'], ['settled deployments and backups', 'e2ee'],
    ['Ask migration recovery', 'plain'], ['Ask migration recovery', 'e2ee'],
  ] as const)('publishes %s without reopening Source access in %s mode', async (scenario, mode) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-owner' })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = { token, encryption: mode === 'plain' ? null
      : { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey),
        contentRoot: deriveAccountContentRootV2(machineKey) } };
    const push = vi.spyOn(PushNotificationClient.prototype, 'sendToAllDevicesAsync').mockResolvedValue(true);
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      notificationChannelCatalog: { status: 'ready', revision: 1, diagnostics: [], channels: [
        NotificationChannelRecordV1Schema.parse({ v: 1, id: 'health-push', kind: 'expo_push', topics: { machines: true } }),
      ] } });
    // Encrypted writes ask the Home who it is and take this Account's own signed recipient key.
    const homeId = `srv_${'n'.repeat(32)}`;
    const currentness = await createAccountSealCurrentnessFixture(credentials, homeId);
    vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    const environment = createDeploymentEnvironmentDetailV1();
    const receipt = createDeploymentReceiptDetailV1();
    // Sanitized receipt identity/order from COR3R-163/startfirst/receipts.json.
    receipt.deployment.id = 'cmwigsovw01n1mcqikeuk9ziy';
    receipt.deployment.requestedAtMs = 1794785248509;
    receipt.content.commitSubject = 'Fix startup readiness';
    const restored = structuredClone(receipt);
    restored.deployment.id = 'cmwigr32001lymcqi1hlq4ub0';
    restored.deployment.requestedAtMs = 1794785173561;
    const previous = structuredClone(restored);
    previous.deployment.id = 'prior-good';
    previous.deployment.requestedAtMs--;
    if (restored.content.sourceIntent.kind !== 'repository' || previous.content.sourceIntent.kind !== 'repository')
      throw new Error('Expected repository receipt fixtures');
    restored.content.sourceIntent.sha = 'b'.repeat(40);
    previous.content.sourceIntent.sha = 'c'.repeat(40);
    let history = [receipt, restored, previous];
    const admitted = { environment: structuredClone(environment), receipt: structuredClone(receipt) };
    const link = environment.targetLinks[0].targetLink;
    link.activeDeploymentId = receipt.deployment.id;
    const request: OwnServerDeploymentRequest = { actionId: 'deployments.deploy',
      input: { serverId: environment.environment.serverId, environmentId: environment.environment.id,
        expectedRevision: environment.environment.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
        requestKey: 'notice-arrival', contentArtifactId: receipt.deployment.contentArtifactId,
        contentHeaderVersion: receipt.deployment.contentHeaderVersion, contentBodyVersion: receipt.deployment.contentBodyVersion },
      receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
        deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: receipt.deployment.state }, context: {} };
    const baseUrl = 'http://settlement-home.test';
    let environmentReads = 0;
    let receiptReads = 0;
    let mutations = 0;
    let advanceDuringNoticeRead = false;
    const rows = new Map<string, { id: string } & Record<string, unknown>>();
    const settledReceipts = new Map<string, typeof receipt>();
    // Only HTTP/storage adapters are substituted. Notice encoding, encryption,
    // retained-condition updates and delivery decisions use the real owners.
    const machineRow = () => ({ id: 'machine-a', active: true,
        revokedAt: null, replacedByMachineId: null, managedMachineRef: null, dataEncryptionKey: null,
        metadata: createMachineContentCodec(mode === 'plain' ? { encryptionMode: 'plain' }
          : { encryptionMode: 'e2ee', encryptionVariant: 'dataKey', encryptionKey: machineKey }).encodeStored({
          host: 'production-host', displayName: 'Production server', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/home/production', happyHomeDir: '/home/production/.happier' }) });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      if (path === '/v1/machines' || path === '/v1/machines/machine-a') {
        const machine = machineRow();
        return { status: 200, data: path === '/v1/machines' ? [machine] : { machine } };
      }
      if (advanceDuringNoticeRead) { receipt.deployment.revision++; advanceDuringNoticeRead = false; }
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
      const row = rows.get(path.split('/')[3]!);
      if (row && path.endsWith('/recipients')) return { status: 200, data: {
        artifactId: row.id, ownerAccountId: 'account-owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey, recipients: [],
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
        callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
      } };
      return { status: row ? 200 : 404, data: row ?? {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, input: unknown) => {
      const path = new URL(url).pathname;
      if (path === '/v3/automations/query') return { status: 200, data: { automations: [], nextCursor: null } };
      if (path === '/v1/machines/read-batch') {
        const { machineIds } = MachineReadBatchRequestV1Schema.parse(input);
        return { status: 200, data: MachineReadBatchResponseV1Schema.parse({ results: machineIds.map(machineId =>
          machineId === 'machine-a' ? { machineId, status: 'found', machine: machineRow() }
            : { machineId, status: 'not_found' }) }) };
      }
      if (path === '/v1/artifacts/read') return artifactReadResponse(input, id => rows.get(id) ?? null);
      expect(path).toMatch(/^\/v1\/artifacts(?:\/|$)/);
      const mutation = readCarrierMutation(input);
      const id = typeof mutation.id === 'string' ? mutation.id : new URL(url).pathname.split('/').at(-1)!;
      const prior = rows.get(id);
      const version = Number(prior?.bodyVersion ?? 0) + 1;
      mutations++;
      const kind = readArtifactMutationKind(input, mutation);
      rows.set(id, { ...prior, ...mutation, id,
        kind: kind.kind ?? prior?.kind ?? null, kindHint: kind.kind === null ? prior?.kindHint ?? null : kind.kindHint,
        ownerAccountId: 'account-owner', access: 'owner', publicAudience: 'none', encryptionMode: mode, headerVersion: version, bodyVersion: version,
        seq: version, createdAt: 1, updatedAt: version });
      return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });
    const host: OwnServerDeploymentTargetHostInput = { credentials, serverId: environment.environment.serverId,
      serverHttpBaseUrl: baseUrl, machineId: environment.environment.controllerMachineId!,
      async readEnvironment() { environmentReads++; return structuredClone(environment); },
      async readReceipt({ deploymentId }) {
        receiptReads++;
        return structuredClone(settledReceipts.get(deploymentId) ?? receipt);
      },
      async *readBuildHistory() { yield* history; },
      async writeTransition() { throw new Error('Notices cannot settle deployments'); },
      runtime: { async acquire() { throw new Error('Notices cannot acquire native effects'); } } };
    const publish = createDeploymentSettlementNotices(host);
    const arrive = async (supplySettled = true) => {
      environmentReads = 0; receiptReads = 0;
      await publish(request, admitted, supplySettled
        ? { environment: structuredClone(environment), receipt: structuredClone(receipt) } : undefined, Promise.resolve({ kind: 'available' }));
      const expectedReads = supplySettled ? 0 : 1;
      expect.soft({ environmentReads, receiptReads }, 'acquire a fresh pair only when the settlement owner has not supplied it')
        .toEqual({ environmentReads: expectedReads, receiptReads: expectedReads });
    };
    receipt.deployment.state = 'failed'; receipt.deployment.revision++;
    receipt.content.failure = { code: 'native_build_failed', phase: 'build' };
    receipt.content.ownServer = { approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({
      v: 1, environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
      targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
      manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'production',
      toolVersion: '2.40.1', services: ['app'], profiles: [], members: link.members.map(({ state: _state, ...member }) => member),
      bindings: environment.content.bindings, images: receipt.content.images, ownServer: environment.content.ownServer,
    }), rollbackTarget: {
      deploymentId: restored.deployment.id, revision: { kind: 'repository', sha: 'b'.repeat(40) },
    } };
    link.activeDeploymentId = restored.deployment.id;
    await arrive(false);
    expect(mutations).toBe(1);
    const store = createCredentialedAccountArtifactStore(credentials);
    const failedArtifact = await runWithServerHttpBaseUrl(baseUrl,
      () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
    expect.soft(failedArtifact && readOwnedNoticeArtifactV1(failedArtifact, 'account-owner')).toMatchObject({
      page: { deploymentId: receipt.deployment.id },
      recoveryChoices: [{ actionId: 'deployments.rollback', label: expect.stringContaining('ccccccc'),
        input: { serverId: host.serverId, environmentId: environment.environment.id,
          targetLinkId: link.id, deploymentId: 'prior-good', contentArtifactId: environment.environment.contentArtifactId } }],
    });
    const failedNotice = failedArtifact && readOwnedNoticeArtifactV1(failedArtifact, 'account-owner');
    expect.soft(failedNotice).toHaveProperty('body', expect.stringContaining('Fix startup readiness'));
    expect.soft(failedNotice).toHaveProperty('body', expect.stringContaining('Production server'));
    expect.soft(failedNotice).toHaveProperty('body', expect.not.stringContaining(receipt.deployment.id));
    expect.soft(failedNotice).toHaveProperty('body', expect.not.stringContaining('machine-a'));
    // This text also reaches email and phones: why it failed, in words, and no internal state names.
    expect.soft(failedNotice).toHaveProperty('body', expect.stringContaining(readDeploymentFailureRecoveryV1('native_build_failed').remedy));
    expect.soft(failedNotice).toHaveProperty('body', expect.not.stringMatching(/Outcome:|unverified|outcome_unknown|\bunknown\b/));
    // Restoration is historical evidence, not an eligible rollback destination.
    history = [receipt, restored];
    await arrive();
    const restoredArtifact = await runWithServerHttpBaseUrl(baseUrl,
      () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
    expect(restoredArtifact && readOwnedNoticeArtifactV1(restoredArtifact, 'account-owner')).not.toHaveProperty('recoveryChoices');
    // A distinct retained receipt of the serving revision is also a no-op.
    previous.content.sourceIntent.sha = restored.content.sourceIntent.sha;
    history = [receipt, restored, previous];
    await arrive();
    expect(mutations, 'same-revision rollback remains absent').toBe(2);
    // An app without health checks settles unverified; it closes the alert as a checked one does.
    receipt.deployment.state = 'running_unverified'; receipt.deployment.revision++;
    link.activeDeploymentId = receipt.deployment.id;
    await arrive();
    expect(mutations).toBe(3);
    const artifact = await runWithServerHttpBaseUrl(baseUrl, () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
    expect(artifact && readOwnedNoticeArtifactV1(artifact, 'account-owner')).toMatchObject({ healthPhase: 'recovered' });
    await arrive();
    await arrive();
    expect(mutations, 'equal settled arrivals publish nothing and do not reopen Source content').toBe(3);
    receipt.deployment.state = 'failed'; receipt.deployment.revision++;
    receipt.content.ownServer.rollbackTarget = null;
    history = [receipt];
    link.activeDeploymentId = undefined;
    advanceDuringNoticeRead = true;
    await arrive();
    expect(mutations, 'an admitted private notice may finish after the receipt revision changes').toBe(4);
    const lateArtifact = await runWithServerHttpBaseUrl(baseUrl,
      () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
    const firstFailure = lateArtifact && readOwnedNoticeArtifactV1(lateArtifact, 'account-owner');
    expect(firstFailure).toMatchObject({ healthPhase: 'open', page: { deploymentId: receipt.deployment.id } });
    expect(firstFailure).not.toHaveProperty('recoveryChoices');

    if (scenario === 'Ask migration recovery') {
      environment.environment.protection = 'nonProduction';
      const observedConfiguration = environment.content.ownServer;
      environment.content.ownServer = createOwnServerEnvironmentConfigurationV1({ ...observedConfiguration,
        migration: { service: 'app', argv: ['migrate'] }, migrationFailurePolicy: 'rollbackCodeOnly',
      });
      receipt.content.ownServer.approvedInputBasis = { ...receipt.content.ownServer.approvedInputBasis, ownServer: {
        ...environment.content.ownServer, migrationFailurePolicy: 'ask',
      } };
      receipt.content.ownServer.rollbackTarget = {
        deploymentId: restored.deployment.id, revision: { kind: 'repository', sha: 'b'.repeat(40) },
      };
      const snapshotId = 'c'.repeat(64);
      const capture = DeploymentPreMigrationBackupV1Schema.parse({ sourceFormat: 'postgresCustom',
        target: { service: 'db', adapter: 'postgres-v1', database: 'app' }, repository: { repository: '/backup' },
        configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'local' },
          occurrenceId: 'storage', config: {}, credentialBindings: [],
          sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
          ownership: { environmentId: environment.environment.id, prefix: environment.environment.id }, retention: { kind: 'keepEverything' } },
        source: { schemaVersion: 1, environmentId: environment.environment.id, sourceId: 'main', kind: 'dump', configRevision: 1,
          repositoryId: 'd'.repeat(64), snapshot: { snapshotId, treeId: 'e'.repeat(64), hostname: 'db',
            time: '2026-12-10T12:00:00Z', paths: ['/database.dump'], tags: [] },
          totalBytesProcessed: 1, totalFilesProcessed: 1, producerChecksumSha256: 'f'.repeat(64) } });
      const noticeId = [...rows.keys()][0]!;
      for (const [state, type] of [['skipped', 'update'], ['running', 'update'], ['failed', 'blocked'], ['succeeded', 'blocked']] as const) {
        receipt.content.steps = [{ id: MIGRATION_STEP, label: 'Run candidate migration', state }];
        if (state === 'succeeded') receipt.content.ownServer.preMigrationBackup = capture;
        await arrive();
        expect([...rows.keys()]).toEqual([noticeId]);
        const notice = await runWithServerHttpBaseUrl(baseUrl, () => store.read(noticeId, { includeSharedAudience: false }));
        expect.soft(notice && readOwnedNoticeArtifactV1(notice, 'account-owner')).toMatchObject({
          type, healthPhase: 'open', page: { deploymentId: receipt.deployment.id },
        });
        if (type === 'blocked') {
          expect.soft(notice && readOwnedNoticeArtifactV1(notice, 'account-owner')).toMatchObject({
            recoveryChoices: [
              ...(state === 'succeeded' ? [{ actionId: 'deployments.rollback', label: 'Restore backup and roll back code',
                input: { deploymentId: restored.deployment.id, restoreBackupId: snapshotId } }] : []),
              { actionId: 'deployments.rollback', label: 'Roll back code only', input: { deploymentId: restored.deployment.id } },
              { actionId: 'inbox.notice.dismiss', input: { artifactId: noticeId } },
            ],
          });
        }
      }

      // Backups that moved since then leave the copy where the current credentials can't open it.
      const offered = (config: Record<string, string>) => deploymentNoticeMigrationRecoveryChoices({ ...environment,
        content: { ...environment.content, backup: { ...capture.configuration, configRevision: 2, config } } },
        link, receipt, noticeId).map(choice => choice.label);
      expect(offered({})).toEqual(['Restore backup and roll back code', 'Roll back code only', 'Keep and fix forward']);
      expect(offered({ path: '/moved' })).toEqual(['Roll back code only', 'Keep and fix forward']);
      const vaultCapture = DeploymentPreMigrationBackupV1Schema.parse({ ...capture,
        configuration: { ...capture.configuration, destinationRef: BACKUP_VAULT_DESTINATION_REF_V1 },
        repository: { repository: 's3:https://vault.example.test/managed/accounts/account-owner/vault' },
      });
      const recoveryChoices = deploymentNoticeMigrationRecoveryChoices({ ...environment,
        content: { ...environment.content, backup: { ...capture.configuration, configRevision: 2, config: { path: '/moved' } } } },
        link, { ...receipt, content: { ...receipt.content, ownServer: { ...receipt.content.ownServer, preMigrationBackup: vaultCapture } } }, noticeId);
      expect.soft(recoveryChoices).toContainEqual(expect.objectContaining({ actionId: 'deployments.rollback',
        input: expect.objectContaining({ deploymentId: restored.deployment.id, restoreBackupId: snapshotId }) }));

      rows.clear();
      const publishFailure = async (failed: typeof receipt) => publish(request,
        { environment: structuredClone(environment), receipt: failed },
        { environment: structuredClone(environment), receipt: failed }, Promise.resolve({ kind: 'available' }));
      const first = structuredClone(receipt);
      first.deployment.settledAtMs = first.deployment.requestedAtMs + 1_000;
      const next = structuredClone(first);
      next.deployment.id = 'later-failed-migration';
      next.deployment.requestedAtMs += 2_000;
      next.deployment.settledAtMs = next.deployment.requestedAtMs + 1_000;
      settledReceipts.set(first.deployment.id, first);
      settledReceipts.set(next.deployment.id, next);
      await publishFailure(first);
      const readNotice = async () => {
        const row = await runWithServerHttpBaseUrl(baseUrl,
          () => store.read(noticeId, { includeSharedAudience: false }));
        return row && readOwnedNoticeArtifactV1(row, 'account-owner');
      };
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        appShellAction: createCliInboxReadAction({ store, accountId: 'account-owner', serverId: host.serverId }) });
      const dismissed = await runWithServerHttpBaseUrl(baseUrl, () => executor.execute('inbox.notice.dismiss', { artifactId: noticeId },
        { surface: 'cli', authority: 'account_automation', serverId: host.serverId,
          runtimeAccountId: 'account-owner', expectedAccountId: 'account-owner' }));
      expect(dismissed).toMatchObject({ ok: true, result: { status: 'dismissed' } });
      const afterDismiss = mutations;
      const beforeReplay = receiptReads;
      await publishFailure(first);
      expect(await readNotice()).toMatchObject({ status: 'dismissed', page: { deploymentId: first.deployment.id } });
      expect(mutations).toBe(afterDismiss);
      expect(receiptReads).toBe(beforeReplay);
      await publishFailure(next);
      expect.soft(await readNotice()).toMatchObject({ status: 'open', page: { deploymentId: next.deployment.id } });
      const afterNext = mutations;
      await publishFailure(first);
      expect.soft(await readNotice()).toMatchObject({ status: 'open', page: { deploymentId: next.deployment.id } });
      expect(mutations).toBe(afterNext);
      expect(receiptReads).toBe(beforeReplay + 2);
      return;
    }

    environment.environment.protection = 'production';
    link.activeDeploymentId = undefined;
    for (const delivery of [{ kind: 'available' as const, alerts: { channels: [], phases: ['open' as const, 'recovered' as const] } }, { kind: 'paused' as const }]) {
      rows.clear(); push.mockClear();
      await publish(request, admitted, { environment: structuredClone(environment), receipt: structuredClone(receipt) }, Promise.resolve(delivery));
      expect(rows.size, 'a saved Off or paused source retains the committed Inbox notice').toBe(1);
      expect(push, 'deployment settlement consumes the alert selection captured at admission').not.toHaveBeenCalled();
    }

    const publishBackup = createBackupSettlementNotices(host);
    const retryTarget = DeploymentBackupTargetV1Schema.parse({ serverId: host.serverId,
      environmentId: environment.environment.id, targetLinkId: link.id, deploymentId: receipt.deployment.id,
      machineId: link.members[0]!.machineId, installationId: link.members[0]!.installationId });
    for (const terminal of ['cancelled', 'backup_failed', 'backup_repository_missing', 'outcome_unknown'] as const) {
      rows.clear();
      const caller = new AbortController();
      const backup = runDeploymentBackupV1({ environmentId: environment.environment.id,
        configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' },
          occurrenceId: 'storage', config: { bucket: 'recovery' },
          credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
          sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
          ownership: { environmentId: environment.environment.id, prefix: environment.environment.id },
          retention: { kind: 'keepEverything' } },
        data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1', database: 'DATABASE_NAME' } }],
        access: { repository: 's3:https://storage.invalid/recovery', passwordFilePath: '/run/secrets/repository-password',
          credentialFiles: [], environmentVariableNames: [], s3: { region: 'us-east-1', addressing: 'path' } },
        signal: caller.signal,
        // Native process IO is the boundary. The backup owner classifies its
        // actual typed outcome and the normal callback persists C1 unchanged.
        async execute() {
          if (terminal === 'cancelled') throw Object.assign(new Error('Stopped'), { code: 'cancelled' });
          if (terminal === 'outcome_unknown') {
            caller.abort();
            return { kind: 'outcome_unknown' };
          }
          return { kind: 'completed', exitCode: terminal === 'backup_repository_missing' ? 10 : 7, stdout: '', stdoutTruncated: false };
        },
        onSettled: (outcome, configRevision, failureCode) => publishBackup({ environment, targetLinkId: link.id,
          operationId: `backup-${terminal}`, check: 'run', outcome, configRevision, retryTarget, failureCode,
          delivery: { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } } }),
      });
      await expect(backup).rejects.toMatchObject({ code: terminal });
      if (terminal === 'cancelled') {
        expect(rows.size, 'deliberate cancellation is not backup failure evidence').toBe(0);
      } else {
        expect(rows.size).toBe(1);
        const artifact = await runWithServerHttpBaseUrl(baseUrl,
          () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
        expect(artifact && readOwnedNoticeArtifactV1(artifact, 'account-owner')).toMatchObject({
          healthPhase: 'open', type: 'update', source: { kind: 'host', topic: 'service_health',
            subject: { kind: 'backup', environmentId: environment.environment.id, check: 'run' } },
        });
        expect(caller.signal.aborted).toBe(terminal === 'outcome_unknown');
        const notice = artifact && readOwnedNoticeArtifactV1(artifact, 'account-owner');
        expect(notice).toHaveProperty('body', expect.not.stringMatching(/Outcome:|outcome_unknown|Operation:|Configuration revision/));
        // The notice says why in words, so nobody has to open the run to learn that the disk is missing.
        if (terminal === 'backup_repository_missing') expect(notice && 'body' in notice ? notice.body : undefined).toContain(readDeploymentFailureRecoveryV1(terminal).remedy);
        if (terminal === 'backup_failed' || terminal === 'backup_repository_missing') expect(notice).toMatchObject({ recoveryChoices: [
          { actionId: 'deployments.backups.run', input: { ...retryTarget,
            expectedRevision: environment.environment.revision, configRevision: 1 } },
        ] });
        else expect(notice).not.toHaveProperty('recoveryChoices');
      }
    }

    // A backup without one of its services is not good news: it stays open, says which one and what helps.
    for (const [outcome, title] of [['succeeded', 'incomplete'], ['failed', 'failed']] as const) {
      rows.clear();
      await publishBackup({ environment, targetLinkId: link.id, operationId: `backup-missing-${outcome}`, check: 'run', outcome,
        configRevision: 1, retryTarget, ...(outcome === 'failed' ? { failureCode: 'backup_source_not_running' } : {}),
        missingServices: ['database-2'], delivery: { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } } });
      const artifact = await runWithServerHttpBaseUrl(baseUrl, () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
      const notice = artifact && readOwnedNoticeArtifactV1(artifact, 'account-owner');
      expect(notice).toMatchObject({ healthPhase: 'open', title: expect.stringContaining(title) });
      expect(notice && 'body' in notice ? notice.body : undefined).toContain(readDeploymentFailureRecoveryV1('backup_source_not_running', { missingServices: ['database-2'] }).remedy);
    }

    for (const [outcome, missingServices, summary] of [
      ['failed', undefined, 'backup failed'],
      ['outcome_unknown', undefined, 'backup not confirmed'],
      ['succeeded', ['database-2'], 'backup incomplete'],
      ['succeeded', undefined, 'backup made'],
    ] as const) {
      rows.clear();
      await publishBackup({ environment, targetLinkId: link.id, operationId: `backup-writers-${summary}`, check: 'run', outcome,
        missingServices, degradedWriters: ['database-1'],
        delivery: { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } } });
      const artifact = await runWithServerHttpBaseUrl(baseUrl, () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
      const notice = artifact && readOwnedNoticeArtifactV1(artifact, 'account-owner');
      expect(notice).toMatchObject({
        source: { kind: 'host', topic: 'service_health',
          subject: { kind: 'backup', environmentId: environment.environment.id, check: 'writer_restart' } },
        healthPhase: 'open', title: expect.stringContaining(`${summary}, but not everything started again`),
        body: expect.stringContaining('database-1'),
      });
    }

    environment.content.backup = {
      configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' },
      occurrenceId: 'storage', config: { bucket: 'recovery' },
      credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
      sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
      ownership: { environmentId: environment.environment.id, prefix: environment.environment.id },
      retention: { kind: 'keepEverything' },
    };
    receipt.deployment.state = 'succeeded';
    link.activeDeploymentId = receipt.deployment.id;
    for (const terminal of ['native_route_unavailable', 'outcome_unknown', 'cancelled', 'target_mismatch'] as const) {
      rows.clear();
      let acquisitions = 0;
      const target = createOwnServerDeploymentTargetForHost({ ...host, runtime: {
        async acquire() {
          acquisitions++;
          throw Object.assign(new Error(terminal), { code: terminal });
        },
      } });
      await expect(target.backup({ actionId: DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1,
        input: { ...retryTarget, expectedRevision: environment.environment.revision, configRevision: 1,
          ...(terminal === 'target_mismatch' ? { installationId: 'foreign-installation' } : {}) },
        context: { operationAcceptance: { operationId: `admitted-backup-${terminal}`, accept() {} } },
      })).rejects.toMatchObject({ code: terminal });
      expect(acquisitions).toBe(terminal === 'target_mismatch' ? 0 : 1);
      if (terminal === 'cancelled' || terminal === 'target_mismatch') {
        expect(rows.size).toBe(0);
        continue;
      }
      // The backup result returns before its notice is stored.
      await vi.waitFor(() => expect(rows.size, 'an admitted run settles even before its native worker starts').toBe(1));
      const artifact = await runWithServerHttpBaseUrl(baseUrl,
        () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
      const notice = artifact && readOwnedNoticeArtifactV1(artifact, 'account-owner');
      expect(notice).toMatchObject({ healthPhase: 'open', source: { kind: 'host', topic: 'service_health',
        subject: { kind: 'backup', environmentId: environment.environment.id, check: 'run' } } });
      if (terminal === 'outcome_unknown') expect(notice).not.toHaveProperty('recoveryChoices');
      else expect(notice).toMatchObject({ recoveryChoices: [{
        actionId: DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1,
        input: { ...retryTarget, expectedRevision: environment.environment.revision, configRevision: 1 },
      }] });
    }

    rows.clear();
    const freshness = WorkflowTriggerListResultV1Schema.parse({ sets: [{ automationId: 'backup-automation',
      revision: 1, enabled: true, health: 'available', triggers: [],
      missedSchedules: [{ triggerId: '11111111-1111-4111-8111-111111111111', dueAt: 100, lastRunAt: null },
        { triggerId: '22222222-2222-4222-8222-222222222222', dueAt: 90, lastRunAt: null }] }],
      backupEnvironments: [{ serverId: host.serverId, environmentId: environment.environment.id }] });
    const freshnessHost = { ...host, async readEnvironment() {
      return { ...environment, backupTarget: { ...retryTarget, expectedRevision: environment.environment.revision, configRevision: 1 } };
    }, async readBackupHistory() { return undefined; } };
    const otherTargets = ['backup-environment-2', 'backup-environment-3'].map(environmentId => ({ serverId: host.serverId, environmentId }));
    let reads = 0;
    let pendingReads = 0;
    let peakReads = 0;
    await publishBackupFreshnessNotices({ ...freshnessHost, async readEnvironment({ environmentId }) {
      reads++;
      peakReads = Math.max(peakReads, ++pendingReads);
      await Promise.resolve();
      pendingReads--;
      const detail = await freshnessHost.readEnvironment();
      return { ...detail, environment: { ...detail.environment, id: environmentId, controllerMachineId: 'another-controller' } };
    } }, { ...freshness, backupEnvironments: [...freshness.backupEnvironments!, ...otherTargets] },
    { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } });
    expect.soft({ reads, peakReads, notices: rows.size }).toEqual({ reads: 3, peakReads: 2, notices: 0 });
    await publishBackupFreshnessNotices(freshnessHost, freshness, { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } });
    expect(rows.size, 'a missed occurrence opens the backup/run condition without native settlement').toBe(1);
    const missedId = [...rows.keys()][0]!;
    const missedArtifact = await runWithServerHttpBaseUrl(baseUrl, () => store.read(missedId, { includeSharedAudience: false }));
    expect(missedArtifact && readOwnedNoticeArtifactV1(missedArtifact, 'account-owner')).toMatchObject({
      recoveryChoices: [{ actionId: 'deployments.backups.run', label: 'Run backup now', input: retryTarget }],
    });
    const afterMissed = mutations;
    await publishBackupFreshnessNotices(freshnessHost, freshness, { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } });
    expect(mutations, 'unchanged Automation wake publishes nothing').toBe(afterMissed);
    const successfulHistoryHost = { ...freshnessHost, async readBackupHistory() {
      return { kind: 'history' as const,
        environmentId: environment.environment.id, configRevision: 1, history: { entries: [] },
        lastSuccessfulBackup: { operationId: 'actual-later-success', completedAt: 101,
          configRevision: 1, snapshotIds: ['successful-snapshot'] } };
    } };
    await publishBackupFreshnessNotices(successfulHistoryHost, freshness, { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } });
    const historyRecovered = await runWithServerHttpBaseUrl(baseUrl,
      () => store.read(missedId, { includeSharedAudience: false }));
    expect(historyRecovered && readOwnedNoticeArtifactV1(historyRecovered, 'account-owner')).toMatchObject({ healthPhase: 'recovered' });
    await publishBackup({ environment, targetLinkId: link.id, operationId: 'actual-later-success',
      check: 'run', outcome: 'succeeded', delivery: { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } } });
    expect([...rows.keys()]).toEqual([missedId]);
    const recoveredBackup = await runWithServerHttpBaseUrl(baseUrl,
      () => store.read(missedId, { includeSharedAudience: false }));
    expect(recoveredBackup && readOwnedNoticeArtifactV1(recoveredBackup, 'account-owner')).toMatchObject({ healthPhase: 'recovered' });

    rows.clear();
    const failure = createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
    await expect(publishBackupFreshnessNotices({ ...freshnessHost, async readEnvironment({ environmentId }) {
      if (environmentId === 'removed-environment') throw failure;
      const detail = await freshnessHost.readEnvironment();
      return { ...detail, environment: { ...detail.environment, id: environmentId },
        backupTarget: { ...detail.backupTarget, environmentId } };
    } }, { ...freshness, backupEnvironments: [{ serverId: host.serverId, environmentId: 'removed-environment' }, ...otherTargets] },
    { kind: 'available', alerts: { channels: [], phases: ['open', 'recovered'] } })).rejects.toBe(failure);
    const survivingNotices = await runWithServerHttpBaseUrl(baseUrl, () => Promise.all([...rows.keys()].map(async id => {
      const artifact = await store.read(id, { includeSharedAudience: false });
      return artifact && readOwnedNoticeArtifactV1(artifact, 'account-owner');
    })));
    expect(survivingNotices).toEqual(otherTargets.map(({ environmentId }) => expect.objectContaining({
      healthPhase: 'open', source: { kind: 'host', topic: 'service_health',
        subject: { kind: 'backup', environmentId, check: 'run' } },
    })));
  });

  it.each([
    { scenario: 'distinct retained image', differentImage: true, displaced: false, superseded: false },
    { scenario: 'identical retained image', differentImage: false, displaced: false, superseded: false },
    { scenario: 'unhealthy replacement still running', differentImage: true, displaced: true, superseded: false },
    { scenario: 'unhealthy replacement with zero prior releases kept', differentImage: true, displaced: true, superseded: false, retention: 0 },
    { scenario: 'newer failed attempt in history', differentImage: true, displaced: true, superseded: true },
    { scenario: 'server that could not join', differentImage: true, displaced: false, superseded: false, join: true },
    { scenario: 'server that could not join before a newer attempt', differentImage: true, displaced: false, superseded: true, join: true },
  ])('[DN2]: targets the retained version after a failed deploy ($scenario)', async ({ differentImage, displaced, superseded, retention, join }) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const baseUrl = 'http://dn2-settlement.test';
    const environment = createDeploymentEnvironmentDetailV1();
    if (retention !== undefined) environment.content.retainPreviousDeployments = retention;
    const link = environment.targetLinks[0].targetLink;
    const makeReceipt = (id: string, state: 'failed' | 'succeeded', requestedAtMs: number, imageChar: string) => {
      const r = createDeploymentReceiptDetailV1();
      r.deployment.id = id;
      r.deployment.environmentId = environment.environment.id;
      r.deployment.targetLinkId = link.id;
      r.deployment.state = state;
      r.deployment.requestedAtMs = requestedAtMs;
      r.deployment.startedAtMs = requestedAtMs + 1;
      r.deployment.settledAtMs = requestedAtMs + 2;
      r.deployment.contentArtifactId = `art-${id}`;
      r.content.sourceIntent = { kind: 'stored', document: 'services: {app: {image: "example/app:latest"}}',
        contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`, profiles: [], services: ['app'] };
      r.content.images = r.content.images.map(image => ({ ...image, configDigest: `sha256:${imageChar.repeat(64)}` }));
      return r;
    };
    const failed = makeReceipt('dep-failed', 'failed', 2_000, 'a');
    const active = makeReceipt('dep-active', 'succeeded', 1_999, 'b');
    const firstRollback = makeReceipt('dep-rollback-1', 'succeeded', 1_998, differentImage ? 'c' : 'b');
    const older = Array.from({ length: 17 }, (_, i) => makeReceipt(`dep-old-${i}`, 'succeeded', 1_997 - i, 'd'));
    const allReceipts = [...(superseded ? [makeReceipt('dep-newer', 'failed', 2_001, 'd')] : []),
      failed, active, firstRollback, ...older];
    const byId = new Map(allReceipts.map(r => [r.deployment.id, r]));
    const page1 = allReceipts.slice(0, 10).map(r => r.deployment);
    const page2 = allReceipts.slice(10).map(r => r.deployment);

    link.activeDeploymentId = active.deployment.id;
    const servers = { 'server-a': 'vps-2', 'server-b': 'vps-3' };
    if (join) {
      link.members = [{ machineId: 'server-a', installationId: 'install-a', state: 'active' },
        { machineId: 'server-b', installationId: 'install-b', state: 'joining' }];
      failed.content.machines = Object.keys(servers);
    }
    if (displaced || join) {
      failed.deployment.predecessorDeploymentId = active.deployment.id;
      const member = link.members[0]!;
      failed.content.machineResults = join ? [
        { machineId: 'server-a', installationId: 'install-a', activation: 'pending', health: 'unknown', steps: [], currentDeploymentId: active.deployment.id },
        { machineId: 'server-b', installationId: 'install-b', activation: 'pending', health: 'unknown', steps: [], restoration: 'failed' },
      ] : [{ machineId: member.machineId, installationId: member.installationId,
        activation: 'succeeded', health: 'unhealthy', steps: [], currentDeploymentId: failed.deployment.id }];
      if (join) failed.content.failure = { code: 'action_request_input_conflict', phase: 'restore' };
      failed.content.ownServer = { approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({
        v: 1, environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
        targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: failed.content.sourceIntent,
        manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'production',
        toolVersion: '2.40.1', services: ['app'], profiles: [], members: link.members.map(({ state: _state, ...row }) => row),
        bindings: environment.content.bindings, images: failed.content.images, ownServer: environment.content.ownServer,
      }), rollbackTarget: { deploymentId: active.deployment.id, revision: {
        kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`,
      } } };
    }
    const rows = new Map<string, { id: string } & Record<string, unknown>>();
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
      const row = rows.get(path.split('/')[3]!);
      return { status: row ? 200 : 404, data: row ?? {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, input: unknown) => {
      const path = new URL(url).pathname;
      if (path === '/v1/machines/read-batch') return { status: 200, data: MachineReadBatchResponseV1Schema.parse({ results:
        MachineReadBatchRequestV1Schema.parse(input).machineIds.map(machineId => {
          const displayName = servers[machineId as keyof typeof servers];
          return !join || !displayName ? { machineId, status: 'not_found' }
            : { machineId, status: 'found', machine: plainMachineRow(machineId, displayName) };
        }) }) };
      if (path === '/v1/artifacts/read') return artifactReadResponse(input, id => rows.get(id) ?? null);
      const mutation = readCarrierMutation(input);
      const id = typeof mutation.id === 'string' ? mutation.id : path.split('/').at(-1)!;
      const version = Number(rows.get(id)?.bodyVersion ?? 0) + 1;
      rows.set(id, { ...rows.get(id), ...mutation, id, ownerAccountId: 'account-owner', access: 'owner',
        publicAudience: 'none', encryptionMode: 'plain', headerVersion: version, bodyVersion: version,
        seq: version, createdAt: 1, updatedAt: version });
      return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });

    let pagesRead = 0;
    let receiptsOpened = 0;
    const host: OwnServerDeploymentTargetHostInput = {
      credentials, serverId: environment.environment.serverId, serverHttpBaseUrl: baseUrl,
      machineId: environment.environment.controllerMachineId!,
      async readEnvironment() { return structuredClone(environment); },
      async readReceipt({ deploymentId }) { receiptsOpened++; return structuredClone(byId.get(deploymentId)!); },
      readBuildHistory(req) {
        return readOwnServerDeploymentReceiptHistoryForHost({
          environmentId: req.environmentId,
          ...(req.skip ? { skip: req.skip } : {}),
          ...(req.stopBefore ? { stopBefore: req.stopBefore } : {}),
          ...(req.stopAfter ? { stopAfter: req.stopAfter } : {}),
          ...(req.settledBatchSize !== undefined ? { settledBatchSize: req.settledBatchSize } : {}),
          async readPage(cursor) {
            pagesRead++;
            return cursor === undefined
              ? { ok: true, items: page1, nextCursor: 'page-2' }
              : { ok: true, items: page2, nextCursor: null };
          },
          async readCurrent(deploymentId) { receiptsOpened++; return structuredClone(byId.get(deploymentId)!); },
          async open(header) { receiptsOpened++; return structuredClone(byId.get(header.id)!); },
        });
      },
      async writeTransition() { throw new Error('Notices cannot settle deployments'); },
      runtime: { async acquire() { throw new Error('Notices cannot acquire native effects'); } },
    };
    const request: OwnServerDeploymentRequest = {
      actionId: 'deployments.deploy',
      input: { serverId: environment.environment.serverId, environmentId: environment.environment.id,
        expectedRevision: environment.environment.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
        requestKey: 'dn2-failed', contentArtifactId: failed.deployment.contentArtifactId!,
        contentHeaderVersion: failed.deployment.contentHeaderVersion!, contentBodyVersion: failed.deployment.contentBodyVersion! },
      receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
        deploymentId: failed.deployment.id, deploymentRevision: failed.deployment.revision, state: 'failed' },
      context: {},
    };
    const publish = createDeploymentSettlementNotices(host);
    await publish(request, { environment: structuredClone(environment), receipt: structuredClone(failed) },
      { environment: structuredClone(environment), receipt: structuredClone(failed) }, Promise.resolve({ kind: 'paused' }));

    const store = createCredentialedAccountArtifactStore(credentials);
    const noticeArtifact = await runWithServerHttpBaseUrl(baseUrl, () => store.read([...rows.keys()][0]!, { includeSharedAudience: false }));
    const notice = noticeArtifact && readOwnedNoticeArtifactV1(noticeArtifact, 'account-owner');
    if (notice?.kind !== ACCOUNT_NOTICE_ARTIFACT_KIND_V1) throw new Error('Expected an Account rollback notice');
    if (join) {
      expect(notice.title).toMatch(/: couldn’t add vps-3$/u);
      expect(notice.body).toContain('The app keeps running on vps-2.');
      expect(notice.body).not.toContain('earlier version');
    }
    const rollbackTarget = join ? null : displaced && !superseded ? active : differentImage ? firstRollback : null;
    expect(notice.recoveryChoices ?? []).toEqual(rollbackTarget ? [
      expect.objectContaining({ actionId: 'deployments.rollback', input: expect.objectContaining({ deploymentId: rollbackTarget.deployment.id }) }),
    ] : []);
    // At zero retention the active receipt is enough; older releases stay unopened.
    expect({ pagesRead, receiptsOpened }).toEqual({ pagesRead: 1, receiptsOpened: retention === 0 ? 1 : 2 });

    if (displaced && !superseded) {
      const choice = notice.recoveryChoices?.find(choice => choice.actionId === 'deployments.rollback');
      const { serverId, environmentId, deploymentId, requestKey, restoreBackupId } = DeploymentRollbackInputV1Schema.parse(choice?.input);
      const prepared = await prepareRollbackForHost({
        input: { serverId, environmentId, deploymentId, requestKey,
          ...(restoreBackupId === undefined ? {} : { restoreBackupId }) },
        context: {},
      }, {
        readEnvironment: host.readEnvironment,
        readReceipt: host.readReceipt,
        async createCandidate(_environment, content) {
          expect(content.images).toEqual(active.content.images);
          expect(content.machineResults).toEqual([]);
          return { contentArtifactId: 'rollback-candidate', contentHeaderVersion: 1, contentBodyVersion: 1 };
        },
      });
      expect(prepared.retained.deployment.id).toBe(active.deployment.id);
    }

    // When there is no active serving deployment, no history pages or decrypts are needed at all.
    pagesRead = 0; receiptsOpened = 0;
    link.activeDeploymentId = undefined;
    await publish(request, { environment: structuredClone(environment), receipt: structuredClone(failed) },
      { environment: structuredClone(environment), receipt: structuredClone(failed) }, Promise.resolve({ kind: 'paused' }));
    expect({ pagesRead, receiptsOpened }).toEqual({ pagesRead: 0, receiptsOpened: 0 });
  });
});
