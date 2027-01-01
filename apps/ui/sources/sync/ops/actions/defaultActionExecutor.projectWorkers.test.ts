import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ProjectWorkerActionInputSchemasV1 } from '@happier-dev/protocol/actions/specs/projectWorkers';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { computeWorkspaceSyncPolicyDigest, WorkspaceSyncRelationshipV1Schema,
  WorkspaceSyncRelationshipsListRpcResultV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture,
  createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { LocalServiceStartApprovalReviewV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock().module;
});
// Only the addressed daemon network is replaced; Account capture and Action policy stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  return createServerScopedMachineRpcBoundaryMock(rpc.machine);
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { executeProjectWorkerActionV1 } = await import('./projectWorkerActions');
let serverId = 'home';
beforeEach(async () => {
  await homes.reset(); await loadSyncSingletonForTests(); rpc.machine.mockReset();
  serverId = await homes.addHome({ name: 'Worker Home', serverUrl: 'https://worker-actions.test',
    serverIdentityId: 'srv_worker_actions', accountId: 'owner', currentAccount: true });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
});
afterEach(async () => { await homes.reset(); });

describe('worker Actions through the captured UI Home', () => {
  it('inspects a retained copy for Can manage and refuses no grant, catching a share holder sent down a custodian-only route', async () => {
    const actionId = 'projects.worker.copy.inspect';
    const homeId = 'srv_worker_actions';
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(13));
    const machine = createMachineFixture({ id: 'shared-controller', installationId: 'source-installation',
      installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'), activeAt: Date.now() });
    const source = createPlainSharedMachineRowFixture({ id: machine.id, custodianAccountId: 'custodian', role: 'manage', machine });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
      body: await createMachineReadBatchResponseFixture(body, id => id === source.id ? source : null).json(),
    }) });
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const input = { kind: 'preview', workspace: { serverId: homeId, refId: 'source' }, machineId: source.id,
      targetMachineId: 'worker', targetWorkspaceRefId: 'copy', expectedRelationship: {
        v: 1, relationshipId: 'retained-copy', controllerMachineId: source.id, alphaWorkspaceRefId: 'source',
        betaWorkspaceRefId: 'copy', mode: 'keep_synced', enabled: true, createdAtMs: 1, updatedAtMs: 1,
        contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      } } as const;
    const result = { ok: true, preview: { targetMachineId: 'worker', workspaceRefId: 'copy', rootFingerprint: 'a'.repeat(64) } };
    const refusal = { ok: false as const, error: 'Workspace sync runtime is unavailable', errorCode: 'workspace_sync_unavailable',
      details: { reason: 'runtime_unavailable' } };
    let hasGrant = true;
    let execution: { ok: true; result: typeof result } | typeof refusal = { ok: true, result };
    homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
      if (!hasGrant) return { status: 403, body: { error: 'credential_scope_denied' } };
      const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'retained-copy-root', installationRecipient: installationRecipientAnswerFixture(keys, machine.installationId!), binding: {
        accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
        machineId: machine.id, installationId: machine.installationId, custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
        admittedMachineRole: 'manage',
        actionId, requestId: envelope.requestId, target: envelope.target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } }) };
    } });
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
      const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      if (envelope.v !== 2 || !executionAuthorization) throw new Error('Expected the sealed retained copy read');
      expect(executionAuthorization.binding.admittedMachineRole).toBe('manage');
      const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
      const material = openManagedControllerActionCodecV1({ authorization: executionAuthorization,
        serverIdentityId: homeId, machineId: machine.id, installationId: machine.installationId!,
        installationXWing: installationXWingFixture(keys.secretKey) });
      if (!material) throw new Error('Expected the controller to open the Action codec');
      const opened = openExternalActionRequestV2({ envelope, binding, material,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
      expect(opened?.input).toEqual(input);
      return { body: prepareExternalActionResponseV2({ request: envelope, binding, material, randomBytes: getRandomBytes,
        executedMachineId: machine.id, execution }).response };
    } });
    rpc.machine.mockRejectedValue(Object.assign(new Error('custodian_only'), { rpcErrorCode: 'RPC_FORBIDDEN' }));
    const inspect = () => executeProjectWorkerActionV1(actionId, input, { expectedAccountId: 'owner' });
    await expect(inspect()).resolves.toEqual(result);
    execution = refusal;
    await expect(inspect()).rejects.toMatchObject({ errorCode: refusal.errorCode, details: refusal.details });
    hasGrant = false;
    await expect(inspect()).rejects.toMatchObject({ errorCode: 'credential_scope_denied' });
    expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(2);
  });

  it.each(['available', 'failed'] as const)('keeps the committed Workspace open when its pushed row read is %s', async pushedRead => {
    const { sync } = await import('@/sync/sync');
    const { storage } = await import('@/sync/domains/state/storage');
    const { createProjectAccountRowsSync } = await import('@/sync/engine/projects/projectAccountRowsSync');
    const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
    const { buildProjectAccountRowPhysicalKeyV1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
    const homeId = 'srv_worker_actions';
    const scope = { serverId, accountId: 'owner' };
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(13));
    const source = { ...createPlainMachineRowFixture({ id: 'source-machine', accountId: 'owner' }),
      installationId: 'source-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
    homes.answer(serverId, '/v1/machines', { body: [source] });
    homes.answer(serverId, `/v1/machines/${source.id}`, { body: { machine: source } });
    const key = { kind: 'workspace-ref' as const, serverId: homeId, id: 'just-opened' };
    const workspace = { serverId: homeId, machineId: source.id, workspaceId: key.id, rootPath: '/source' };
    const row = ProjectAccountRowV1Schema.parse({ key, revision: 1, content: { t: 'plain', v: { key,
      value: { id: key.id, serverId: homeId, machineId: source.id, rootPath: workspace.rootPath, createdAtMs: 1 } } } });
    // Before the push, this client cannot recover the committed row by exact read.
    let rowDelivered = false;
    let readFailed = false;
    const readError = new Error('Workspace row read failed');
    const owner = createProjectAccountRowsSync({ scope,
      cipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: n => new Uint8Array(n) }),
      transport: { list: async () => ({ status: 'listed', coverage: 'complete', rows: [] }),
        read: async () => {
          if (readFailed) throw readError;
          return rowDelivered ? { status: 'present', row } : { status: 'absent' };
        },
        mutate: async () => { throw new Error('unexpected mutation'); } },
      isCurrent: () => true, apply: (...args) => storage.getState().applyProjectAccountRowsForScope(scope, ...args) });
    await owner.refresh();
    // Hydrate the real app composition with that Account's real held owner, without mocking internal decisions.
    const priorScope = Reflect.get(sync, 'pendingSettingsScope');
    const priorOwner = Reflect.get(sync, 'projectAccountRowsRuntime');
    Reflect.set(sync, 'pendingSettingsScope', scope);
    Reflect.set(sync, 'projectAccountRowsRuntime', Promise.resolve(owner));
    try {
      let openAcknowledged = false;
      homes.answer(serverId, '/v1/actions/projects.open/execution-authorization', { select: body => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'source-open-root', installationRecipient: installationRecipientAnswerFixture(installation, source.installationId), binding: {
          accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
          machineId: source.id, installationId: source.installationId, custodianAccountId: 'owner', accountEncryptionMode: 'plain',
          actionId: 'projects.open', requestId: request.envelope.requestId, target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        } }) };
      } });
      homes.answer(serverId, '/v1/actions/projects.open', { select: body => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        openAcknowledged = true;
        return { body: { v: 1, actionId: 'projects.open', requestId: request.envelope.requestId,
          execution: { ok: true, result: { kind: 'opened', workspace, directory: workspace.rootPath, setup: 'notRequired' } } } };
      } });
      const executor = createDefaultActionExecutor();
      const context = { serverId, expectedAccountId: 'owner', surface: 'ui' as const, authority: 'present_user' as const,
        executionRunTargetMachineId: source.id };
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const create = () => executor.execute('workspace.sync.relationship.create', { v: 1, sourceWorkspaceRefId: key.id,
        targetMachineId: 'worker-machine', targetPath: '/worker-copy', mode: 'keep_synced',
        destinationIntent: 'materialize_from_source_workspace', purpose: 'worker_clean_copy',
        contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } }, context);
      let opened = false;
      const opening = executor.executeConfirmed('projects.open', { serverId: homeId, machineId: source.id,
        source: { kind: 'folder', path: workspace.rootPath }, materialization: { kind: 'attach' } }, context)
        .then(result => { opened = true; return result; });
      const outcome = opening.then(result => ({ result }), error => ({ error }));
      await vi.waitFor(async () => {
        if (opened) expect(await opening).toMatchObject({ ok: true, result: { kind: 'opened' } });
        expect(openAcknowledged).toBe(true);
      });
      // Let the acknowledged Action settle; a ready result must still wait for the producer's row.
      await new Promise<void>(resolve => setImmediate(resolve));
      // Reproduce the live caller: if Open already reported success, issue its first create now.
      // A corrected Open stays pending, so that same first create follows the pushed completion below.
      const prematureCreate = opened ? await create() : null;
      if (pushedRead === 'failed') {
        readFailed = true;
        await owner.refreshKeys([buildProjectAccountRowPhysicalKeyV1(key)]);
        expect(await outcome).toMatchObject({ result: { ok: true, result: { kind: 'opened', workspace } } });
        readFailed = false;
      }
      rowDelivered = true;
      await owner.refreshKeys([buildProjectAccountRowPhysicalKeyV1(key)]);
      expect(await opening).toMatchObject({ ok: true, result: { kind: 'opened', workspace } });
      // A real create enters source admission exactly once after Open, with no user retry.
      homes.answer(serverId, '/v1/actions/workspace.sync.relationship.create/execution-authorization', { select: body => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'source-home-root', installationRecipient: installationRecipientAnswerFixture(installation, 'source-installation'), binding: {
          accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
          machineId: source.id, installationId: 'source-installation', custodianAccountId: 'owner', accountEncryptionMode: 'plain',
          actionId: 'workspace.sync.relationship.create', requestId: request.envelope.requestId, target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        } }) };
      } });
      homes.answer(serverId, '/v1/actions/workspace.sync.relationship.create', { select: body => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, actionId: 'workspace.sync.relationship.create', requestId: request.envelope.requestId,
          execution: { ok: true, result: { kind: 'approval_request_created', actionId: 'workspace.sync.relationship.create', artifactId: 'create-admitted' } } } };
      } });
      const firstCreate = prematureCreate ?? await create();
      expect(firstCreate, JSON.stringify(firstCreate))
        .toMatchObject({ ok: true, result: { artifactId: 'create-admitted' } });
      expect(homes.requestsFor('/v1/actions/projects.open')).toHaveLength(1);
    } finally {
      Reflect.set(sync, 'pendingSettingsScope', priorScope);
      Reflect.set(sync, 'projectAccountRowsRuntime', priorOwner);
    }
  });

  it.each(['workspace.sync.relationship.create', 'workspace.sync.relationship.replace'] as const)(
    'admits %s at the source Home before Ask and retains the UI requester for a shared target', async actionId => {
      await homes.requireUiApproval(serverId, actionId);
      const homeId = 'srv_worker_actions';
      const sourceId = 'source-machine';
      const installation = installationKeyPairFixture(new Uint8Array(32).fill(13));
      const source = { ...createPlainMachineRowFixture({ id: sourceId, accountId: 'owner' }),
        installationId: 'source-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
      const target = { ...createPlainMachineRowFixture({ id: 'shared-target', accountId: 'other-owner' }),
        access: { custodian: { accountId: 'other-owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } as const };
      homes.answer(serverId, '/v1/machines', { body: [source, target] });
      homes.answer(serverId, `/v1/machines/${sourceId}`, { body: { machine: source } });
      const key = { kind: 'workspace-ref' as const, serverId: homeId, id: 'source-workspace' };
      homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [
        ProjectAccountRowV1Schema.parse({ key, revision: 1, content: { t: 'plain', v: { key,
          value: { id: key.id, serverId: homeId, machineId: sourceId, rootPath: '/source', createdAtMs: 1 } } } }),
      ] } });
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const input = { v: 1, sourceWorkspaceRefId: key.id, targetMachineId: target.id, targetPath: '/worker-copy',
        mode: 'keep_synced', destinationIntent: actionId === 'workspace.sync.relationship.replace' ? 'use_existing' : 'materialize_from_source_workspace',
        purpose: 'worker_clean_copy', contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
        ...(actionId === 'workspace.sync.relationship.replace' ? { replaceRelationshipId: 'previous-link' } : {}) };
      const confirmation = actionId === 'workspace.sync.relationship.replace' ? { actionId,
        inputDigest: computeActionInputApprovalDigestV1(actionId, input), requestId: 'ui-sync-request',
        accountId: 'owner', serverId: homeId, target: { kind: 'machine' as const, machineId: sourceId } } : undefined;
      rpc.machine.mockResolvedValue({ type: 'approval_required', approval: { v: 1,
        consequences: ['replace_nonempty_workspace_target'], serverId: homeId, machineId: target.id,
        canonicalRoot: '/worker-copy', rootFingerprint: 'a'.repeat(64), operationId: 'ui-sync-request' } });
      homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(request.machineId).toBe(sourceId);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'source-home-root', installationRecipient: installationRecipientAnswerFixture(installation, source.installationId), binding: {
          accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
          machineId: sourceId, installationId: source.installationId, custodianAccountId: 'owner', accountEncryptionMode: 'plain',
          actionId, requestId: request.envelope.requestId, target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        } }) };
      } });
      homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(request.envelope).toMatchObject({ requestId: 'ui-sync-request', target: { kind: 'machine', machineId: sourceId }, input });
        const invocation = openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
          purpose: { kind: 'external_action' }, machineId: sourceId, installationId: source.installationId,
          serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true })?.invocation;
        expect(invocation).toMatchObject({ caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' });
        expect(invocation?.presentUserConfirmation).toEqual(confirmation);
        return { body: { v: 1, actionId, requestId: request.envelope.requestId,
          execution: { ok: true, result: { kind: 'approval_request_created', actionId, artifactId: 'source-approval' } } } };
      } });
      const executor = createDefaultActionExecutor();
      const context = {
        serverId, expectedAccountId: 'owner', surface: 'ui', actionRequestId: 'ui-sync-request',
        defaultSessionMachineId: 'session-provenance-machine',
        ...(confirmation ? { presentUserConfirmation: confirmation } : {}),
      } as const;
      expect(await executor.execute(actionId, input, context))
        .toEqual({ ok: true, result: { kind: 'approval_request_created', actionId, artifactId: 'source-approval' } });
      expect(await executor.execute(actionId, input, { ...context,
        externalActionTarget: { kind: 'machine', machineId: target.id } }))
        .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
      expect(await executor.execute(actionId, input, { ...context, executionRunTargetMachineId: target.id }))
        .toMatchObject({ ok: false, errorCode: 'target_mismatch' });
      expect(rpc.machine).not.toHaveBeenCalled();
      expect(homes.requestsFor(`/v1/actions/${actionId}/execution-authorization`)).toHaveLength(1);
      expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
      expect(homes.requestsFor(PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/list')).toHaveLength(3);
    });

  it.each(['acknowledged', 'caller-retired', 'account-retired', 'ack-lost'] as const)(
    'settles an admitted copy through Home HTTP (%s)', async disposition => {
      const actionId = 'workspace.sync.relationship.create';
      const homeId = 'srv_worker_actions';
      const key = { kind: 'workspace-ref' as const, serverId: homeId, id: 'source-workspace' };
      homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [
        ProjectAccountRowV1Schema.parse({ key, revision: 1, content: { t: 'plain', v: { key,
          value: { id: key.id, serverId: homeId, rootPath: '/source', createdAtMs: 1, machineId: 'source-machine' } } } }),
      ] } });
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const input = { v: 1, sourceWorkspaceRefId: key.id, targetMachineId: 'worker-machine', targetPath: '/worker-copy',
        mode: 'keep_synced', destinationIntent: 'materialize_from_source_workspace', purpose: 'worker_clean_copy',
        contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } };
      const output = { v: 1, relationshipId: 'copy-relationship', created: true, controllerMachineId: 'source-machine',
        sourceWorkspaceRefId: key.id, targetWorkspaceRefId: 'worker-workspace', status: {
          relationshipId: 'copy-relationship', controllerMachineId: 'source-machine', state: 'watching',
          alphaPath: '/source', betaPath: '/worker-copy', mode: 'keep_synced',
          endpointStates: { alpha: null, beta: null }, conflictCount: 0, lastCycleObservedAtMs: 1,
        } };
      const caller = new AbortController();
      let committed = false;
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let reached!: () => void;
      const entered = new Promise<void>(resolve => { reached = resolve; });
      await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId: 'source-machine', tokenEpoch: 0,
        requesterInvocation: 'credentials', execute: async () => output });
      homes.answer(serverId, `POST /v1/actions/${actionId}`, { select: body => {
          const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          committed = true;
          reached();
          if (disposition === 'ack-lost') throw new TypeError('Network response lost');
          return { respondAfter: held, body: { v: 1, actionId, requestId: request.envelope.requestId,
            execution: { ok: true, result: output } } };
      } });
      const pending = createDefaultActionExecutor().execute(actionId, input, {
        serverId, expectedAccountId: 'owner', surface: 'ui', signal: caller.signal, actionRequestId: 'copy-lifetime',
      });
      try {
        expect(await Promise.race([entered.then(() => 'issued'), pending])).toBe('issued');
        if (disposition === 'caller-retired') caller.abort();
        if (disposition === 'account-retired') {
          const { TokenStorage } = await import('@/auth/storage/tokenStorage');
          await TokenStorage.removeCredentialsForServerUrl('https://worker-actions.test', { serverId });
        }
        release();
        expect(committed).toBe(true);
        expect(await pending).toMatchObject(disposition === 'account-retired' || disposition === 'ack-lost'
          ? { ok: false, errorCode: 'outcome_unknown' } : { ok: true, result: output });
        expect(rpc.machine).not.toHaveBeenCalled();
      } finally { release(); await pending; }
    });

  it('returns the receiving Service refusal without a self-approval for the person’s own UI start', async () => {
    await homes.requireUiApproval(serverId, 'localServices.launcher.start');
    const request = { machineId: 'worker-machine', targetId: 'web',
      workspace: { serverId: 'srv_worker_actions', machineId: 'source', workspaceId: 'checkout', rootPath: '/source' },
      declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'web' } } };
    const refusal = { protocolVersion: 1, machineId: request.machineId, targetId: request.targetId,
      status: 'denied', reasonCode: 'project_service_effect_changed',
      snapshot: { v: 1, machineId: request.machineId, updatedAt: 1, targets: [] } };
    homes.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: { v: 1, rows: [] } });
    const review = LocalServiceStartApprovalReviewV1Schema.parse({
      request, target: { ...request.workspace, machineId: request.machineId },
      reviewedEffect: { command: 'serve web' }, reviewedEffectDigest: 'a'.repeat(64),
      setup: { required: false, project: { serverId: request.workspace.serverId, projectId: 'project' },
        reviewedEffect: { commands: [] }, reviewedEffectDigest: 'no-setup' },
    });
    rpc.machine.mockResolvedValueOnce({ protocolVersion: 1, snapshot: refusal.snapshot, startReview: review })
      .mockResolvedValueOnce(refusal);
    const presentUserActionConfirmation = vi.fn(async () => true);
    expect(await createDefaultActionExecutor({ presentUserActionConfirmation }).execute('localServices.launcher.start', request, {
      serverId, expectedAccountId: 'owner', surface: 'ui',
    })).toEqual({ ok: true, result: refusal });
    expect(presentUserActionConfirmation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      input: request, preview: expect.objectContaining({ serviceStartReview: review }),
    }));
    expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId,
      machineId: request.machineId, method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START, payload: request }));
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
  });

  it.each(['agent', 'voice'] as const)('requires the native Service review before publishing the %s approval', async surface => {
    await homes.requireUiApproval(serverId, 'localServices.launcher.start');
    const request = { machineId: 'worker-machine', targetId: 'web',
      workspace: { serverId: 'srv_worker_actions', machineId: 'source', workspaceId: 'checkout', rootPath: '/source' },
      declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'web' } } };
    rpc.machine.mockResolvedValueOnce({ protocolVersion: 1, snapshot: { v: 1, machineId: 'worker-machine', updatedAt: 1, targets: [] },
      startReview: { ok: false, errorCode: 'project_service_effect_changed', error: 'project_service_effect_changed' } });
    expect(await createDefaultActionExecutor().execute('localServices.launcher.start', request, {
      serverId, expectedAccountId: 'owner', surface,
    })).toMatchObject({ ok: false, errorCode: 'project_service_effect_changed' });
    expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId: 'srv_worker_actions', accountId: 'owner',
      machineId: 'worker-machine', method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
      payload: { machineId: 'worker-machine', startReview: { request, surface } } }));
  });

  it.each(['ui', 'agent'] as const)('lists Sync relationships from the %s Action surface on the exact controller', async surface => {
    const result = WorkspaceSyncRelationshipsListRpcResultV1Schema.parse({ controllerMachineId: 'controller', sets: [], relationships: [], remoteRelationships: [],
      membership: { workspaceRefId: null, found: null }, discoveryAvailable: true });
    rpc.machine.mockResolvedValueOnce(result);
    expect(await createDefaultActionExecutor().execute('workspace.sync.relationships.list', { controllerMachineId: 'controller' }, {
      serverId, expectedAccountId: 'owner', surface,
    })).toEqual({ ok: true, result });
    expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId: 'srv_worker_actions', machineId: 'controller',
      method: 'daemon.workspaceSync.relationships.list.v1', payload: {} }));
  });

  it.each(['linked', 'unlinked'] as const)('resolves a %s member through the captured Account graph and refuses a contradictory controller before transport', async state => {
    const fields = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const definition = WorkspaceSyncRelationshipV1Schema.parse({ v: 1, relationshipId: 'worker-link', controllerMachineId: 'controller',
      alphaWorkspaceRefId: 'source', betaWorkspaceRefId: 'worker', mode: 'keep_synced',
      contentPolicy: { ...fields, policyDigest: computeWorkspaceSyncPolicyDigest(fields) }, enabled: false, createdAtMs: 1, updatedAtMs: 1 });
    const refs = [{ id: 'source', serverId, machineId: 'controller', rootPath: '/source', createdAtMs: 1 },
      { id: 'worker', serverId, machineId: 'worker-machine', rootPath: '/worker', createdAtMs: 1 }];
    const graphKey = { kind: 'relationship-graph' as const };
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [
      ...refs.map(ref => { const key = { kind: 'workspace-ref' as const, serverId, id: ref.id };
        return ProjectAccountRowV1Schema.parse({ key, revision: 1, content: { t: 'plain', v: { key, value: ref } } }); }),
      ProjectAccountRowV1Schema.parse({ key: graphKey, revision: 1, content: { t: 'plain', v: { key: graphKey, value: { relationships: state === 'linked' ? [definition] : [] } } } }),
    ] } });
    const result = WorkspaceSyncRelationshipsListRpcResultV1Schema.parse({ controllerMachineId: 'controller', sets: [], relationships: [],
      remoteRelationships: [], membership: { workspaceRefId: 'worker', found: false }, discoveryAvailable: true });
    rpc.machine.mockResolvedValueOnce(result);
    const owner = createDefaultActionExecutor();
    const context = { serverId, expectedAccountId: 'owner', surface: 'ui' as const };
    expect(await owner.execute('workspace.sync.relationships.list', { workspaceRefId: 'worker' }, context)).toEqual({ ok: true, result });
    expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId: 'srv_worker_actions', accountId: 'owner', machineId: state === 'linked' ? 'controller' : 'worker-machine',
      method: 'daemon.workspaceSync.relationships.list.v1', payload: { workspaceRefId: 'worker' } }));
    rpc.machine.mockClear();
    expect(await owner.execute('workspace.sync.relationships.list', { workspaceRefId: 'worker', controllerMachineId: 'wrong' }, context))
      .toMatchObject({ ok: false, errorCode: 'relationship_changed' });
    expect(rpc.machine).not.toHaveBeenCalled();
    rpc.machine.mockResolvedValueOnce({ errorCode: 'controller_unavailable', error: 'Controller unavailable' });
    expect(await owner.execute('workspace.sync.relationships.list', { controllerMachineId: 'controller' }, context))
      .toMatchObject({ ok: false, errorCode: 'controller_unavailable' });
  });

  it('returns the person’s worker preference conflict without creating a self-approval', async () => {
    await homes.requireUiApproval(serverId, 'projects.worker.preferences.set');
    const preference = { enabled: false, unavailable: 'fail', allowAdHoc: true, scriptOverrides: {} } as const;
    homes.answer(serverId, '/v1/projects/execution/config/read', { body: {
      status: 'present', revision: 4, content: { t: 'plain', v: { ...preference, services: {} } },
    } });
    const { Modal } = await import('@/modal');
    const confirm = vi.mocked(Modal.confirm);
    confirm.mockClear().mockResolvedValueOnce(true);
    const result = await executeProjectWorkerActionV1('projects.worker.preferences.set', {
        workspace: { serverId, refId: 'checkout' }, expectedRevision: 'absent', expected: { kind: 'absent' },
        next: { enabled: false, unavailable: 'ask', allowAdHoc: true, scriptOverrides: {} },
      }, { expectedAccountId: 'owner' });
    expect(result).toEqual({ status: 'conflict', preference, revision: 4, provenance: 'saved' });
    expect(confirm).toHaveBeenCalledOnce();
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
    expect(rpc.machine).not.toHaveBeenCalled();
  });

  it.each([
    { errorCode: 'indeterminate', details: { kind: 'outcomeUnknown' } },
    { errorCode: 'workspace_sync_relationship_in_use', details: { dependencies: [{ workspaceRefId: 'copy', operationId: 'busy', state: 'running' }] } },
  ])('preserves the receiving retirement disposition $errorCode', async failure => {
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
      actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.worker.copy.retire': ['ui'] } },
    } }, version: 1 } });
    const example = ProjectWorkerActionInputSchemasV1['projects.worker.copy.retire'].parse(
      JSON.parse(getActionSpec('projects.worker.copy.retire').examples!.voice!.argsExample!),
    );
    const request = { ...example, workspace: { ...example.workspace, serverId: 'srv_worker_actions' },
      removeTargetCopy: { workspaceRefId: example.expectedRelationship.betaWorkspaceRefId, rootFingerprint: 'a'.repeat(64) } };
    const receiver = vi.fn().mockReturnValue(failure);
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: 'projects.worker.copy.retire', machineId: example.machineId, tokenEpoch: 0,
      requesterInvocation: 'credentials', execute: receiver, failure: () => ({ error: failure.errorCode, ...failure }),
    });
    await expect(executeProjectWorkerActionV1('projects.worker.copy.retire', request)).rejects.toMatchObject(failure);
    expect(receiver).toHaveBeenCalledExactlyOnceWith(request, expect.objectContaining({ requesterAccountContext: expect.any(Object) }));
  });

  it.each([false, true])('carries confirmed retirement with signed requester custody (remove copy: %s)', async removeCopy => {
    await homes.requireUiApproval(serverId, 'projects.worker.copy.retire');
    const example = ProjectWorkerActionInputSchemasV1['projects.worker.copy.retire'].parse(
      JSON.parse(getActionSpec('projects.worker.copy.retire').examples!.voice!.argsExample!),
    );
    const request = { ...example, workspace: { ...example.workspace, serverId: 'srv_worker_actions' },
      ...(removeCopy ? { removeTargetCopy: {
        workspaceRefId: example.expectedRelationship.betaWorkspaceRefId, rootFingerprint: 'a'.repeat(64),
      } } : {}) };
    const receiver = vi.fn().mockReturnValue({ status: 'retired' });
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: 'projects.worker.copy.retire', machineId: request.machineId, tokenEpoch: 0, execute: receiver,
    });
    const actionRequestId = 'reviewed-retained-copy';
    expect(await createDefaultActionExecutor().executeConfirmed('projects.worker.copy.retire', request, {
      serverId, expectedAccountId: 'owner', surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId,
    })).toMatchObject({ ok: true, result: { status: 'retired' } });
    expect(receiver).toHaveBeenCalledExactlyOnceWith(request, expect.objectContaining({
      authorization: expect.objectContaining({ binding: expect.objectContaining({
        accountId: 'owner', machineId: request.machineId, requestId: actionRequestId,
      }) }),
    }));
    expect(rpc.machine).not.toHaveBeenCalled();
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
  });

  it('reads copy-missing status through the Account Action on an exact shared Worker', async () => {
    const input = { workspace: { serverId: 'srv_worker_actions', refId: 'checkout' },
      destination: { kind: 'machine', machineId: 'worker' }, purpose: 'finite' };
    const status = { eligible: false, candidate: null, load: { kind: 'unknown' }, explanation: 'worker_copy_missing',
      workerCopy: { serverId: input.workspace.serverId, sourceWorkspaceRefId: 'checkout',
        sourceMachineId: 'source', targetMachineId: 'worker' } };
    const receiver = vi.fn().mockReturnValue(status);
    const denied = { errorCode: 'project_worker_access_denied', error: 'project_worker_access_denied' };
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: 'projects.worker.status', machineId: 'worker', tokenEpoch: 0, sharedMachineRole: 'manage',
      custodian: { accountId: 'worker-owner', displayName: 'Worker owner' },
      execute: receiver,
      failure: result => result === denied ? denied : null,
    });
    rpc.machine.mockResolvedValue({ ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden' });
    const owner = createDefaultActionExecutor();
    const context = { serverId, expectedAccountId: 'owner', surface: 'ui' as const, authority: 'present_user' as const };
    expect(await owner.execute('projects.worker.status', input, context)).toEqual({ ok: true, result: status });
    expect(receiver).toHaveBeenCalledWith(input, expect.objectContaining({
      authorization: expect.objectContaining({ binding: expect.objectContaining({
        accountId: 'owner', custodianAccountId: 'worker-owner', machineId: 'worker',
      }) }),
    }));
    receiver.mockReturnValueOnce(denied);
    expect(await owner.execute('projects.worker.status', input, context)).toMatchObject({ ok: false, ...denied });
    receiver.mockReturnValueOnce({ eligible: true, candidate: { serverId, machineId: 'other' },
      load: { kind: 'unknown' }, explanation: 'load_unknown' });
    expect(await owner.execute('projects.worker.status', input, context)).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    expect(rpc.machine).not.toHaveBeenCalled();
  });

  it('withdraws a late status response when the captured Account credential retires', async () => {
    const input = { workspace: { serverId: 'srv_worker_actions', refId: 'checkout' },
      destination: { kind: 'machine', machineId: 'worker' }, purpose: 'finite' };
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: 'projects.worker.status', machineId: 'worker', tokenEpoch: 0,
      execute: async () => {
        await homes.switchAccount(serverId, 'replacement');
        return { eligible: true, candidate: { serverId: input.workspace.serverId, machineId: 'worker' },
          load: { kind: 'known', running: 0, queued: 0, accepting: true, runAtMost: null }, explanation: 'eligible' };
      },
    });
    expect(await createDefaultActionExecutor().execute('projects.worker.status', input, {
      serverId, expectedAccountId: 'owner', surface: 'ui',
    })).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
    expect(homes.findByServerUrl('https://worker-actions.test')?.accountId).toBe('replacement');
  });

  it('ends the public helper wait when its original Account retires', async () => {
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
      actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'projects.worker.copy.retire': ['ui'] } },
    } }, version: 1 } });
    const example = ProjectWorkerActionInputSchemasV1['projects.worker.copy.retire'].parse(
      JSON.parse(getActionSpec('projects.worker.copy.retire').examples!.voice!.argsExample!),
    );
    const request = { ...example, workspace: { ...example.workspace, serverId: 'srv_worker_actions' } };
    const receiver = vi.fn(async () => {
      await homes.switchAccount(serverId, 'replacement');
      return { status: 'retired' };
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: 'projects.worker.copy.retire', machineId: request.machineId, tokenEpoch: 0, requesterInvocation: 'optional', execute: receiver,
    });
    await expect(executeProjectWorkerActionV1('projects.worker.copy.retire', request, { expectedAccountId: 'owner' }))
      .rejects.toMatchObject({ errorCode: 'outcome_unknown' });
    expect(homes.findByServerUrl('https://worker-actions.test')?.accountId).toBe('replacement');
    expect(receiver).toHaveBeenCalledTimes(1);
    expect(rpc.machine).not.toHaveBeenCalled();
  });
});
