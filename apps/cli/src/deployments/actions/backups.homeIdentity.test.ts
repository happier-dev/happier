import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { computeExternalActionRequestEnvelopeDigestV1, openExternalActionResponseV2, sealExternalActionRequestV2,
  type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createDaemonDeploymentActionDeps } from '../createDaemonDeploymentActionDeps';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createDeploymentBackupActionForHost } from './backups';

// Installation identity is the OS persistence boundary; admission and host stay real.
vi.mock('@/daemon/identity/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/identity/store')>(),
  readInstallationIdentityIfExistsSync: () => ({ installationId: 'installed' }),
}));


it('admits alias and canonical backup history through the real host and refuses foreign targets before effects', async () => {
  const reads: unknown[] = [];
  const executor = createActionExecutor({
    // Home metadata is the HTTP boundary; scope derivation remains real.
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('Unexpected full Environment read'); },
      async ({ environmentId }) => ({ ok: true, environment: { id: environmentId, projectSourceId: 'source', purpose: 'standard' } })),
    deploymentBackupAction: createDeploymentBackupActionForHost({
    serverId: 'canonical-home', machineId: 'machine', async assertCurrent() {},
    async readBackupOperations(input) { reads.push(input); return []; },
    async backup() { throw new Error('History cannot execute a native effect'); },
  }) });
  const context = { surface: 'cli' as const, authority: 'present_user' as const,
    serverId: 'alias', serverIdentityId: 'canonical-home', runtimeAccountId: 'account' };
  const input = { serverId: 'alias', machineId: 'machine', installationId: 'installed', environmentId: 'environment',
    targetLinkId: 'link', deploymentId: 'deployment', expectedRevision: 1, configRevision: 1 };
  for (const serverId of ['alias', 'canonical-home']) {
    const result = await executor.execute('deployments.backups.history', { ...input, serverId }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'history', environmentId: 'environment' } });
  }
  expect(reads).toEqual([ { ...input, serverId: 'canonical-home' }, { ...input, serverId: 'canonical-home' } ]);
  expect(await executor.execute('deployments.backups.history', { ...input, serverId: 'foreign' }, context))
    .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
  expect(await executor.execute('deployments.backups.history', { ...input, machineId: 'other' }, context))
    .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
  expect(await executor.execute('deployments.backups.history', { ...input, installationId: 'other' }, context))
    .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
  expect(reads).toHaveLength(2);
});

it('normalizes restore before preparing its destructive review and rejects foreign input before review', async () => {
  const reviewed: unknown[] = [];
  const executor = createActionExecutor({ prepareDeploymentRestore: async request => {
    reviewed.push(request.input);
    return { ok: false, errorCode: 'review_probe', error: 'review_probe' };
  } });
  const context = { surface: 'cli' as const, authority: 'present_user' as const,
    serverId: 'alias', serverIdentityId: 'canonical-home', runtimeAccountId: 'account' };
  const input = { serverId: 'alias', machineId: 'machine', installationId: 'installed', environmentId: 'environment',
    targetLinkId: 'link', deploymentId: 'deployment', expectedRevision: 1, mode: 'confirm',
    prepareOperationId: 'prepared', source: { kind: 'repository', snapshotId: 'snapshot' } };
  expect(await executor.execute('deployments.backups.restore', input, context))
    .toMatchObject({ ok: false, errorCode: 'review_probe' });
  expect(reviewed).toEqual([{ ...input, serverId: 'canonical-home' }]);
  expect(await executor.execute('deployments.backups.restore', { ...input, serverId: 'foreign' }, context))
    .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
  expect(reviewed).toHaveLength(1);
});

it('opens retained Restore review once under the requester and refuses an installed Account record', async () => {
  const custodian = 'installed-account';
  const requester = 'requesting-account';
  const target = { serverId: 'canonical-home', machineId: 'machine', installationId: 'installed' };
  const operationId = 'installed-private-prepare';
  const operations = createHostActionOperationRuntime({ ...target, custodyBinding: {
    serverId: target.serverId, installationId: target.installationId,
  }, resolveAccountId: async () => custodian });
  operations.store.create({ operationId, scope: { accountId: custodian, machineId: target.machineId },
    actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, title: 'Prepare restore', cancellation: 'supported', inputIdentity: '{}' });
  operations.store.succeed(operationId, { kind: 'prepared', operationId, evidence: {} });

  const context = (actorAccountId: string) => ({
    surface: 'cli' as const, authority: 'present_user' as const, serverId: target.serverId,
    runtimeAccountId: actorAccountId, machineAdmission: { actorAccountId, custodianAccountId: custodian,
      machineId: target.machineId, installationId: target.installationId, role: 'manage' as const,
      encryptionMode: 'plain' as const },
  });
  expect(await operations.readRestorePreparation({ operationId, context: context(custodian) }))
    .toMatchObject({ operationId, state: 'succeeded' });

  const reviews: Array<{ id: string; accountId: string | undefined }> = [];
  let nativeAcquisitions = 0;
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: custodian })).toString('base64url')}.signature`, encryption: null };
  const executor = createActionExecutor(createRequesterBoundDeploymentActionDeps({ ...target,
    credentials, serverHttpBaseUrl: 'https://backup-home.test',
    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
    async readOperation(id, caller) {
      reviews.push({ id, accountId: caller.runtimeAccountId });
      return operations.readRestorePreparation({ operationId: id, context: caller });
    },
    runtime: { async acquire() { nativeAcquisitions++; throw new Error('Review cannot run a native Restore'); } },
  }));
  const outcome = await executor.execute(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, { ...target,
    environmentId: 'environment', targetLinkId: 'link', deploymentId: 'deployment',
    expectedRevision: 1, mode: 'confirm', prepareOperationId: operationId,
    source: { kind: 'repository', snapshotId: 'snapshot' },
  }, context(requester));
  expect(reviews).toEqual([{ id: operationId, accountId: requester }]);
  expect(outcome).toMatchObject({ ok: false, errorCode: 'restore_prepare_required' });
  expect(nativeAcquisitions).toBe(0);
});

it('refuses an unresolved or ambiguous Home mapping before entering the host', async () => {
  let effects = 0;
  const executor = createActionExecutor({ resolveServerProfileScopeId: () => null,
    deploymentBackupAction: async () => { effects++; throw new Error('Unresolved Home cannot reach host'); } });
  expect(await executor.execute('deployments.backups.history', { serverId: 'alias', machineId: 'machine',
    installationId: 'installed', environmentId: 'environment', targetLinkId: 'link', deploymentId: 'deployment', expectedRevision: 1, configRevision: 1 },
    { surface: 'cli', authority: 'present_user', serverId: 'alias', runtimeAccountId: 'account' }))
    .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
  expect(effects).toBe(0);
});

it('reads predecessor backups from both Accounts through Home while inventory uses the replacement Link', async () => {
  const detail = createDeploymentEnvironmentDetailV1();
  detail.environment.serverId = 'srv_backup_history';
  const selected = createDeploymentTargetLinkHeaderV1({ id: 'replacement', predecessorTargetLinkId: 'retired',
    contentArtifactId: 'replacement-artifact', activeDeploymentId: 'current-deployment',
    members: [{ machineId: 'machine-a', installationId: 'installed', state: 'active' }] });
  const retired = createDeploymentTargetLinkHeaderV1({ id: 'retired', contentArtifactId: 'retired-artifact' });
  const unrelated = createDeploymentTargetLinkHeaderV1({ id: 'unrelated', contentArtifactId: 'unrelated-artifact' });
  const managed = createDeploymentTargetLinkHeaderV1({ id: 'managed-db', environmentId: detail.environment.id, role: 'data',
    targetKind: 'postgres', source: { kind: 'plugin', contribution: { pluginId: 'neon', localId: 'postgres' } },
    contentArtifactId: 'managed-artifact', machines: [], members: [] });
  detail.environment.runtimeTargetLinkId = selected.id;
  const accountId = 'requesting-account';
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
  const context = { surface: 'cli' as const, runtimeAccountId: accountId };
  const input = { serverId: detail.environment.serverId, machineId: 'machine-a', installationId: 'installed',
    environmentId: detail.environment.id, targetLinkId: selected.id, deploymentId: 'current-deployment',
    expectedRevision: detail.environment.revision, configRevision: 1 };
  const operations = createHostActionOperationRuntime({ serverId: input.serverId, machineId: input.machineId,
    custodyBinding: { serverId: input.serverId, installationId: input.installationId },
    resolveAccountId: async () => accountId });
  const { store } = operations;
  const capture = (operationId: string, targetLinkId: string, owner: string, placement: Partial<typeof input> = {}) => {
    store.create({ operationId, scope: { accountId: owner, machineId: input.machineId },
      actionId: 'deployments.backups.run', title: 'Backup', cancellation: 'unsupported', inputIdentity: JSON.stringify({
        ...input, targetLinkId, installationId: 'installation-a', ...placement,
      }) });
    store.succeed(operationId, { kind: 'verified', operationId, manifests: [{
      schemaVersion: 1, environmentId: input.environmentId, sourceId: 'database', kind: 'dump', configRevision: 1,
      repositoryId: 'a'.repeat(64), producerChecksumSha256: 'b'.repeat(64),
      snapshot: { snapshotId: 'c'.repeat(64), treeId: 'd'.repeat(64), hostname: 'host',
        time: '2026-11-04T10:00:00Z', paths: ['database.dump'], tags: [] },
      totalBytesProcessed: 10, totalFilesProcessed: 1,
    }] });
  };
  capture('retained-capture', retired.id, accountId);
  capture('unrelated-capture', unrelated.id, accountId);
  capture('other-account-capture', retired.id, 'other-account');
  capture('different-home-capture', retired.id, 'other-account', { serverId: 'other-home' });
  capture('different-environment-capture', retired.id, 'other-account', { environmentId: 'other-environment' });
  capture('different-installation-capture', retired.id, 'other-account', { installationId: 'other-installation' });
  const failedOperationId = 'private-failure-operation';
  store.create({ operationId: failedOperationId, scope: { accountId: 'other-account', machineId: input.machineId },
    actionId: 'deployments.backups.run', title: 'Private backup', cancellation: 'unsupported', inputIdentity: JSON.stringify(input) });
  store.fail(failedOperationId, { error: 'private repository or credential', errorCode: 'native_error' });
  let admitted = true;
  let mode: 'plain' | 'e2ee' = 'plain';
  const encryptedCredentials = { ...credentials, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
  const encryptedResource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials: encryptedCredentials, mode: 'e2ee' });
  if (encryptedResource.mode !== 'e2ee') throw new Error('Expected an encrypted Environment fixture');
  const encode = (value: unknown) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
    : encodeBase64(encryptWithDataKey(value, encryptedResource.dataKey));

  // Simulate Home granting the current Link body while retaining predecessor headers.
  vi.spyOn(axios, 'request').mockImplementation(async () => ({ status: 200, data: {
    ...(admitted ? { ok: true, environment: detail.environment, secretScope: detail.secretScope, targetLinks: [selected, retired, unrelated, managed] }
      : { ok: false, error: 'deployment_access_denied' }),
  } }));
  const artifactRequests = vi.spyOn(axios, 'get').mockImplementation(async url => {
    const id = new URL(String(url)).pathname.split('/').at(-1);
    if (id === 'encryption') return { status: 200, data: { mode, updatedAt: 1 } };
    if (id === 'currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
    const artifact = id === detail.environment.contentArtifactId
      ? { kind: 'deployment-environment.v1', value: detail.content }
      : id === selected.contentArtifactId ? { kind: 'deployment-target-link.v1', value: detail.targetLinks[0].content } : null;
    if (!artifact) throw createActionExecuteFailureError({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' });
    return { status: 200, data: { id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
      encryptionMode: mode, dataEncryptionKey: mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : encryptedResource.dataEncryptionKey,
      header: encode({ kind: artifact.kind, title: 'Fixture' }),
      body: encode({ body: JSON.stringify(artifact.value) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
  });
  try {
    const makeDeps = (requesterCredentials: Parameters<typeof createDaemonDeploymentActionDeps>[0]['credentials']) =>
      createDaemonDeploymentActionDeps({ credentials: requesterCredentials, serverId: input.serverId, serverHttpBaseUrl: 'https://backup-home.test',
        machineId: input.machineId, resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: { async acquire() { throw new Error('The unconfigured repository cannot reach native acquisition'); } },
        readBackupOperations: (target, caller, admittedEnvironment) =>
          operations.readDeploymentBackupOperations({ target, context: caller, admittedEnvironment }),
      });
    const deps = makeDeps(credentials);
    const history = await deps.deploymentBackupAction!('deployments.backups.history', input, context);
    expect.soft(history).toMatchObject({ kind: 'history', history: { entries: expect.arrayContaining([
      expect.objectContaining({ operationId: 'retained-capture' }),
      expect.objectContaining({ operationId: 'other-account-capture' }),
    ]) } });
    expect(JSON.stringify(history)).not.toMatch(/unrelated-capture|different-(?:home|environment|installation)-capture/);
    Object.assign(detail.environment.capabilities, { manage: false, deploy: true });
    const deployer = await deps.deploymentBackupAction!('deployments.backups.history', input, context);
    expect(deployer).toEqual(history);
    Object.assign(detail.environment.capabilities, { deploy: false });
    const viewer = await deps.deploymentBackupAction!('deployments.backups.history', input, context);
    expect(viewer).toEqual({ kind: 'history', audience: 'reader', environmentId: input.environmentId, history: { entries: [
      { action: 'backup', completedAt: expect.any(Number), state: 'failed' },
      { action: 'backup', completedAt: expect.any(Number), state: 'succeeded' },
      { action: 'backup', completedAt: expect.any(Number), state: 'succeeded' },
    ] } });
    admitted = false;
    expect(await deps.deploymentBackupAction!('deployments.backups.history', input, context))
      .toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    admitted = true;
    mode = 'e2ee';
    expect(await deps.deploymentBackupAction!('deployments.backups.history', input, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
    const wrongKey = makeDeps({ ...encryptedCredentials, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } });
    expect(await wrongKey.deploymentBackupAction!('deployments.backups.history', input, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
    expect(await makeDeps(encryptedCredentials).deploymentBackupAction!('deployments.backups.history', input, context))
      .toEqual(viewer);
    const historyAction = 'deployments.backups.history';
    const inventoryAction = 'deployments.backups.inventory';
    const principal = { accountId, authentication: { kind: 'account', tokenEpoch: 0 }, authority: 'present_user' } as const;
    const target = { kind: 'machine', machineId: input.machineId } as const;
    vi.spyOn(await import('@/daemon/identity/store'), 'readOrCreateInstallationXWingSeed')
      .mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(18) };
    const binding = { serverIdentityId: input.serverId, accountId, authentication: principal.authentication,
      actionId: historyAction, requestId: 'reader-history', target } as const;
    const envelope = sealExternalActionRequestV2({ writePolicy: 'invocation',
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input, material, randomBytes: tweetnacl.randomBytes });
    const signedAdmission = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-home-proof', binding: {
      ...binding, machineId: input.machineId, installationId: input.installationId, custodianAccountId: 'installed-account',
      accountEncryptionMode: 'e2ee', admittedMachineRole: 'use', restrictedTarget: true, environmentId: input.environmentId,
      deploymentBackupHistoryAudience: 'reader', deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(historyAction, input),
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } });
    const requesterHttpProjection = { accountId, serverId: input.serverId, serverIdentityId: input.serverId,
      serverHttpBaseUrl: 'https://backup-home.test', accountEncryptionMode: 'e2ee' as const,
      async isCurrent() { return true; }, async createRequestHeaders() { return { 'x-fixture-home-proof': 'signed' }; },
    };
    const signedReader = { ...context, externalActionExecutionAuthorization: { ...signedAdmission, requesterHttpProjection } };
    const executionAuthorization = sealManagedControllerActionCodecV1({ authorization: signedAdmission, material,
      ...installationRecipientFixture(installation, input.installationId), randomBytes: tweetnacl.randomBytes });
    Object.defineProperty(executionAuthorization, 'requesterHttpProjection', { value: requesterHttpProjection });
    artifactRequests.mockClear();
    const reply = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: historyAction, principal,
      envelope, executionAuthorization,
      currentMachineId: input.machineId, currentAccountId: 'installed-account', currentInstallationId: input.installationId,
      currentServerId: input.serverId, surface: 'ui', externalActionMachineRequestPrivateKey: installation.secretKey,
      verifyExecutionAuthorization: async () => true,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'installed-without-key', encryption: null } }),
      executor: createActionExecutor({
        ...createRequesterBoundDeploymentActionDeps({ credentials: { token: 'installed-without-key', encryption: null },
          serverId: input.serverId, serverHttpBaseUrl: 'https://backup-home.test', machineId: input.machineId,
          resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
          runtime: { async acquire() { throw new Error('History cannot acquire a backup destination'); } },
          readBackupOperations: (target, caller, admittedEnvironment) =>
            operations.readDeploymentBackupOperations({ target, context: caller, admittedEnvironment }),
        }),
      }),
    });
    expect.soft(reply, JSON.stringify(reply)).toMatchObject({ kind: 'response', response: { v: 2 } });
    if (reply.kind === 'response') {
      expect.soft(JSON.stringify(reply.response)).not.toContain('completedAt');
      expect.soft(openExternalActionResponseV2({ envelope: reply.response, request: envelope, binding, material }))
        .toEqual({ ok: true, result: viewer });
    }
    expect.soft(artifactRequests).not.toHaveBeenCalled();

    expect.soft(await deps.deploymentBackupAction!(inventoryAction, input, {
      ...signedReader, externalActionExecutionAuthorization: { ...signedReader.externalActionExecutionAuthorization,
        binding: { ...signedAdmission.binding, actionId: inventoryAction,
          deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(inventoryAction, input) } },
    })).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
    expect.soft(await deps.deploymentBackupAction!(historyAction, { ...input, environmentId: 'other-environment' }, signedReader))
      .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
    const members = selected.members;
    selected.members = [{ machineId: input.machineId, installationId: 'other-installation', state: 'active' }];
    expect.soft(await deps.deploymentBackupAction!(historyAction, input, signedReader))
      .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
    selected.members = members;
    selected.activeDeploymentId = 'new-deployment';
    expect.soft(await deps.deploymentBackupAction!(historyAction, input, signedReader))
      .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
    selected.activeDeploymentId = input.deploymentId;

    const { deploymentId: _deploymentId, ...withoutReceipt } = input;
    const receiptless = { ...withoutReceipt, targetLinkId: managed.id };
    const managedReader = { ...signedReader, externalActionExecutionAuthorization: {
      ...signedReader.externalActionExecutionAuthorization,
      binding: { ...signedAdmission.binding, deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(historyAction, receiptless) },
    } };
    capture('managed-capture', managed.id, 'other-account', { installationId: input.installationId, deploymentId: undefined });
    const oldController = detail.environment.controllerMachineId;
    detail.environment.controllerMachineId = input.machineId;
    expect.soft(await deps.deploymentBackupAction!(historyAction, receiptless, managedReader)).toMatchObject({
      kind: 'history', audience: 'reader', history: { entries: [{ action: 'backup', completedAt: expect.any(Number), state: 'succeeded' }] },
    });
    detail.environment.controllerMachineId = 'different-controller';
    expect.soft(await deps.deploymentBackupAction!(historyAction, receiptless, managedReader))
      .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
    detail.environment.controllerMachineId = oldController;

    mode = 'plain';
    Object.assign(detail.environment.capabilities, { deploy: true });
    const inventory = await deps.deploymentBackupAction!('deployments.backups.inventory', input, context);
    expect(inventory, JSON.stringify(inventory)).toMatchObject({ ok: false, errorCode: 'backup_required' });
  } finally { vi.restoreAllMocks(); }
});
