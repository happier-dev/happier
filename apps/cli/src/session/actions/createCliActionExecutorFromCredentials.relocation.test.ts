import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';

import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { createLocalServiceActionConfirmationNonceV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';

const token = 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43);
const credentials = { token, encryption: null, credentialProvenance: 'api_token' as const };
const sourceRef = { id: 'source-ref', serverId: 'source-home', machineId: 'source-coordinator', rootPath: '/source', createdAtMs: 1 };
const selectedTarget = { machineId: 'new-worker' };
const prepare = { projectSourceId: 'source', sourceRevision: 1,
  repository: { kind: 'github', deployment: 'https://github.com', repository: 'prepare/app' },
  baseCommit: 'a'.repeat(40), workspace: { kind: 'workspace-ref', serverId: sourceRef.serverId, id: sourceRef.id },
  sessionRef: { serverId: sourceRef.serverId, sessionId: 'preparation-session' },
  target: { environmentId: 'staging', targetLinkId: 'staging-target', expectedTargetLinkRevision: 2 } };
const input = { workspace: { serverId: 'source-home', refId: sourceRef.id }, sourceMachineId: sourceRef.machineId, serviceName: 'worker', requestId: 'move',
  currentTarget: { kind: 'managed_service', managedServiceId: 'native-instance', machineId: 'old-worker' },
  destination: { kind: 'workers', destination: { kind: 'machine', machineId: 'new-worker' } },
  desiredPlacement: { workspace: { serverId: 'source-home', refId: sourceRef.id }, serviceName: 'worker', expectedRevision: 'absent',
    expected: { kind: 'absent' }, value: { runsOn: { kind: 'workers', destination: { kind: 'machine', machineId: 'new-worker' } }, unavailable: 'fail' } },
  selectedTarget };
const servers: Server[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });

async function network(refs = [sourceRef], readRefusal?: Readonly<{ status: number; error: string }>) {
  const actions: unknown[] = [];
  const projectReads: unknown[] = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    const body: unknown = raw ? JSON.parse(raw) : null;
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/account/encryption') {
      response.end(JSON.stringify({ mode: 'plain', updatedAt: 0 })); return;
    }
    if (request.url === '/v1/machines') {
      response.end(JSON.stringify([{ id: 'other-default-machine', active: true, revokedAt: null, replacedByMachineId: null, kind: 'persistent' }])); return;
    }
    if (request.url?.startsWith('/v1/account/project-rows/')) {
      projectReads.push(body);
      if (readRefusal) {
        response.statusCode = readRefusal.status;
        response.end(JSON.stringify({ error: readRefusal.error })); return;
      }
      response.end(JSON.stringify(projectAccountRowsReadHttpResponse([
        ...refs.map(ref => createPlainProjectAccountRefRow(ref)),
        ...Array.from({ length: 1024 }, (_, index) => {
          const key = { kind: 'project-organization', serverId: sourceRef.serverId, projectKey: `unrelated-${index}` };
          return { key, revision: 0, content: { t: 'plain', v: { key, value: {} } } };
        }),
      ], request.url, body).data)); return;
    }
    const envelope = body && typeof body === 'object' ? body as Readonly<Record<string, unknown>> : {};
    // Action identity belongs to the real HTTP route, not the strict request body.
    const syncActionId = request.url?.split('/').at(-1);
    if (syncActionId === 'workspace.sync.relationship.create' || syncActionId === 'workspace.sync.relationship.replace') {
      actions.push({ actionId: syncActionId, ...envelope });
      response.end(JSON.stringify({ v: 1, actionId: syncActionId, requestId: envelope.requestId,
        execution: { ok: false, errorCode: 'workspace_root_identity_unavailable', error: 'Workspace root identity is unavailable' } }));
      return;
    }
    const actionId = request.url?.includes('localServices.actions.stopManaged')
      ? 'localServices.actions.stopManaged' : request.url?.includes('deployments.prepare') ? 'deployments.prepare' : 'projects.service.relocate';
    actions.push({ actionId, ...envelope });
    response.end(JSON.stringify({ v: 1, actionId, requestId: envelope.requestId,
      execution: { ok: true, result: actionId === 'localServices.actions.stopManaged'
        ? { v: 1, requestId: 'exact-native-stop', action: 'stop_managed', status: 'denied', reasonCode: 'unknown_managed_service' }
        : actionId === 'deployments.prepare' ? { kind: 'handedOff', sessionRef: { serverId: sourceRef.serverId, sessionId: 'prepared-session' } }
          : { status: 'unchanged', currentTarget: input.currentTarget } } }));
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing network fixture address');
  return { endpoint: `http://127.0.0.1:${address.port}`, actions, projectReads };
}

describe('CLI relocation source routing', () => {
  it('routes path-free Prepare through the accepted workspace using the real API-token SDK transport', async () => {
    const boundary = await network();
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: sourceRef.serverId, serverApiUrl: boundary.endpoint });
    const result = await executor.execute('deployments.prepare', prepare, { surface: 'mcp' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'handedOff' } });
    expect(boundary.actions).toEqual([expect.objectContaining({ actionId: 'deployments.prepare',
      target: { kind: 'machine', machineId: sourceRef.machineId }, input: prepare })]);
    expect(boundary.projectReads).toEqual([{ key: prepare.workspace }]);
  });

  it.each([
    { actionId: 'workspace.sync.relationship.create', destinationIntent: 'materialize_from_source_workspace', replacement: {} },
    { actionId: 'workspace.sync.relationship.replace', destinationIntent: 'use_existing', replacement: { replaceRelationshipId: 'old-relationship' } },
  ] as const)('routes $actionId to the accepted source before target inspection', async ({ actionId, destinationIntent, replacement }) => {
    const homeId = 'srv_source_home';
    const boundary = await network([{ ...sourceRef, serverId: homeId }]);
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-profile',
      serverIdentityId: homeId, serverApiUrl: boundary.endpoint });
    const policy = { v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [] } as const;
    const sync = { v: 1, sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'new-worker',
      targetPath: '/copy', mode: 'keep_synced', purpose: 'worker_clean_copy',
      destinationIntent,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, ...replacement };
    const execution = await executor.execute(actionId, sync, { surface: 'cli' });
    expect(execution, JSON.stringify(execution)).toMatchObject({ ok: false, errorCode: 'workspace_root_identity_unavailable' });
    expect(boundary.actions).toEqual([expect.objectContaining({ actionId, input: sync,
      target: { kind: 'machine', machineId: sourceRef.machineId } })]);
    expect(boundary.projectReads).toEqual([{ key: { kind: 'workspace-ref', serverId: homeId, id: sourceRef.id } }]);

    await expect(executor.execute(actionId, sync, { surface: 'cli',
      externalActionTarget: { kind: 'machine', machineId: 'new-worker' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(boundary.actions).toHaveLength(1);

    const storedToken = `e30.${Buffer.from(JSON.stringify({ sub: 'requester-account', tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' },
    })).toString('base64url')}.signature`;
    const stored = createCliActionExecutorFromCredentials({ credentials: { token: storedToken, encryption: null,
      credentialProvenance: 'stored_session' }, serverId: 'source-profile', serverIdentityId: homeId,
      serverApiUrl: boundary.endpoint, externalActionClient: true });
    await expect(stored.execute(actionId, sync, { surface: 'cli',
      externalActionTarget: { kind: 'machine', machineId: 'new-worker' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(boundary.projectReads).toHaveLength(3);
    expect(boundary.actions).toHaveLength(1);
  });

  const nativeStop = { requestId: 'exact-native-stop', action: 'stop_managed' as const, force: false,
    target: { kind: 'managed_service' as const, machineId: 'old-worker', managedServiceId: 'observed-native-instance' } };
  const confirmedStop = { ...nativeStop, confirmationNonce: createLocalServiceActionConfirmationNonceV1(nativeStop) };
  it('binds the explicit native control Machine before PAT dispatch without borrowing the configured default', async () => {
    const boundary = await network();
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-home', serverApiUrl: boundary.endpoint });
    await expect(executor.execute('localServices.actions.stopManaged', confirmedStop, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: true, result: { status: 'denied', reasonCode: 'unknown_managed_service' } });
    expect(boundary.actions).toEqual([expect.objectContaining({ actionId: 'localServices.actions.stopManaged',
      target: { kind: 'machine', machineId: 'old-worker' }, input: confirmedStop })]);
    const scopedTarget = { kind: 'machine' as const, machineId: 'old-worker',
      project: { machineId: 'old-worker', directory: '/old', workspaceRefId: 'old-ref' } };
    await expect(executor.execute('localServices.actions.stopManaged', confirmedStop,
      { surface: 'cli', externalActionTarget: scopedTarget }))
      .resolves.toMatchObject({ ok: true, result: { status: 'denied', reasonCode: 'unknown_managed_service' } });
    expect(boundary.actions[1]).toMatchObject({ actionId: 'localServices.actions.stopManaged',
      target: scopedTarget, input: confirmedStop });
  });
  it('refuses explicit native control targets conflicting with captured Machine or existing target authority before PAT dispatch', async () => {
    const boundary = await network();
    const fixed = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-home', serverApiUrl: boundary.endpoint,
      machineId: 'source-coordinator' });
    await expect(fixed.prepare('localServices.actions.stopManaged', confirmedStop, { surface: 'cli' }))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'target_unavailable' } });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-home', serverApiUrl: boundary.endpoint });
    await expect(executor.prepare('localServices.actions.stopManaged', confirmedStop,
      { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: 'source-coordinator' } }))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'target_unavailable' } });
    await expect(executor.prepare('localServices.actions.stopManaged', { ...confirmedStop, action: 'restart_managed' }, { surface: 'cli' }))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'invalid_parameters' } });
    expect(boundary.actions).toEqual([]);
  });
  it.each(['cli', 'agent', 'mcp'] as const)('routes %s relocation through the accepted SOURCE using real rows and SDK transport', async surface => {
    const boundary = await network();
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-home', serverApiUrl: boundary.endpoint });
    await expect(executor.execute('projects.service.relocate', input, { surface })).resolves.toMatchObject({ ok: true });
    expect(boundary.actions).toEqual([expect.objectContaining({ target: { kind: 'machine', machineId: 'source-coordinator' } })]);
    expect(boundary.projectReads).toEqual([{ key: { kind: 'workspace-ref', serverId: sourceRef.serverId, id: sourceRef.id } }]);
  });
  it('resolves portable SOURCE rows with the stable Home identity while routing through the local profile', async () => {
    const boundary = await network([{ ...sourceRef, serverId: 'srv_source_home' }]);
    const portableInput = { ...input, workspace: { ...input.workspace, serverId: 'srv_source_home' },
      desiredPlacement: { ...input.desiredPlacement,
        workspace: { ...input.desiredPlacement.workspace, serverId: 'srv_source_home' } } };
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-profile',
      serverIdentityId: 'srv_source_home', serverApiUrl: boundary.endpoint });
    await expect(executor.execute('projects.service.relocate', portableInput, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: true });
    expect(boundary.actions).toEqual([expect.objectContaining({ target: { kind: 'machine', machineId: 'source-coordinator' } })]);
  });
  it('refuses captured source target conflicts before PAT dispatch rather than widening their authority', async () => {
    const boundary = await network();
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-home', serverApiUrl: boundary.endpoint });
    await expect(executor.prepare('projects.service.relocate', input, { surface: 'cli',
      externalActionTarget: { kind: 'machine', machineId: 'old-worker' } }))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'target_unavailable' } });
    await expect(executor.prepare('projects.service.relocate', input, { surface: 'cli',
      externalActionTarget: { kind: 'session', sessionId: 'captured-session' } }))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'target_unavailable' } });
    expect(boundary.actions).toEqual([]);
  });
  it('preserves a matched source Machine project scope in the actual PAT envelope', async () => {
    const boundary = await network();
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-home', serverApiUrl: boundary.endpoint });
    const target = { kind: 'machine' as const, machineId: 'source-coordinator',
      project: { machineId: 'source-coordinator', directory: '/source', workspaceRefId: sourceRef.id } };
    await expect(executor.execute('projects.service.relocate', input, { surface: 'cli', externalActionTarget: target }))
      .resolves.toMatchObject({ ok: true });
    expect(boundary.actions).toEqual([expect.objectContaining({ target })]);
  });
  const policy = { v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [] } as const;
  it.each([
    ['workspace.sync.relationship.create', { v: 1, sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'new-worker',
      targetPath: '/copy', mode: 'keep_synced', purpose: 'worker_clean_copy',
      destinationIntent: 'materialize_from_source_workspace',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } }],
    ['projects.service.relocate', input],
    ['deployments.prepare', prepare],
  ] as const)('carries the Home refusal for %s without dispatching', async (actionId, actionInput) => {
    const boundary = await network([sourceRef], { status: 403, error: 'action_forbidden' });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: sourceRef.serverId, serverApiUrl: boundary.endpoint });
    const result = await executor.execute(actionId, actionInput, { surface: 'cli' });
    expect(boundary.projectReads).toEqual([{ key: prepare.workspace }]);
    expect(boundary.actions).toEqual([]);
    expect(result).toMatchObject({ ok: false, errorCode: 'action_forbidden', failureCause: {
      phase: 'project_rows.read', errorClass: 'HttpStatusError', errorCode: 'action_forbidden', httpStatus: 403,
    } });
  });
  it('distinguishes an absent source, a different Home and cancellation without dispatching', async () => {
    const boundary = await network();
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'source-home', serverApiUrl: boundary.endpoint });
    await expect(executor.prepare('projects.service.relocate', { ...input, workspace: { ...input.workspace, refId: 'unavailable-source' } }, { surface: 'cli' }))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'workspace_ref_unavailable' } });
    await expect(executor.prepare('projects.service.relocate', { ...input, workspace: { ...input.workspace, serverId: 'other-home' } }, { surface: 'cli' }))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'server_target_mismatch' } });
    await expect(executor.prepare('projects.service.relocate', input, { surface: 'cli', signal: AbortSignal.abort() }))
      .resolves.toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'cancelled' } });
    expect(boundary.actions).toEqual([]);
  });
});
