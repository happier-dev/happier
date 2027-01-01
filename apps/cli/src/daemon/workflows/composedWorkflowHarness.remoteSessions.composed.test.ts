import { deliverMuseToSshGuest, startWorkflowWithSelectedFreshSession, expectFreshSessionPlacementRefusal } from './composedWorkflowHarnessCases.composed.testkit';
import { accountId, agentTarget, currentness, freshSessionRecords, machineId, openRowProgress, projectDirectory, readSessionReadiness, rowFor, sealDirectAccepted, sessionInputBoundary, step, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';


it.skipIf(process.platform === 'win32')('locates Muse installed by its declared recipe in the SSH guest', async () => {
  expect(await deliverMuseToSshGuest('installed')).toMatch(/\/guest\/\.local\/bin\/muse$/u);
});

it.each([
  { ownReceiver: true, copyProjectFiles: false },
  { ownReceiver: false, copyProjectFiles: false },
  { ownReceiver: true, copyProjectFiles: true },
])('records a pooled fresh Session on an owned receiver only with a prepared workspace ($ownReceiver, $copyProjectFiles)', async ({ ownReceiver, copyProjectFiles }) => {
  const directory = await projectDirectory();
  const runId = '41414141-4141-4141-8141-414141414149';
  const remoteSessionId = 'owned-pool-session';
  const sessionInput = sessionInputBoundary({}, { sessionId: remoteSessionId });
  const receiver = 'worker-computer';
  const workerDirectory = '/worker-home';
  const poolId = '11111111-1111-4111-8111-111111111111';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null }, blocks: [step('launch')] };
  const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition,
    newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId },
    ...(copyProjectFiles ? { projectFiles: { kind: 'copy_once' } } : {}) });
  const kit = createWorkflowRunStorageTestkit({ runId, machineId, accountId, origin: { kind: 'direct' }, acceptedEnvelope });
  const resolvePool = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (!String(url).endsWith('/v1/machines/pools/resolve')) return await writeSessionReadiness(String(url), body);
    expect(body).toMatchObject({ purpose: 'workflow', poolId });
    const result = { kind: 'resolved', poolId, machineId: receiver, priorityTier: 0 };
    return { status: 200, data: result };
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (!String(url).endsWith(`/v1/machines/${receiver}`)) return await readSessionReadiness(String(url));
    return { status: 200, data: { machine: { id: receiver, kind: 'persistent', active: true, managedMachineRef: null, revokedAt: null, replacedByMachineId: null, access: {
      role: ownReceiver ? 'manage' : 'use', accessState: 'ready', resourceMode: 'plain',
      custodian: { accountId: ownReceiver ? accountId : 'foreign-owner', displayName: 'Worker owner' },
    } } } };
  });
  const prepare = vi.fn(async () => ({ ok: true as const, preparedTarget: { ok: true as const, directory: workerDirectory,
    directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null } }));
  const committedStarts: unknown[] = [];
  const remote: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']> = async request => {
    const row = rowFor(kit, 'launch')!;
    committedStarts.push({ request, workspace: openRowProgress(kit, row).workspace, invocationId: row.id });
    const session = createSessionRecordFixture({ id: remoteSessionId, active: true, encryptionMode: 'plain',
      machineId: receiver, metadata: JSON.stringify({ machineId: receiver, path: workerDirectory,
        claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) });
    freshSessionRecords.set(session.id, session);
    return session.id;
  };
  const coordinate = workflowDaemonProcess({ storage: kit, directory, sessionInput, remoteSessionStartup: remote, prepareFreshSessionTarget: prepare });
  const outcome = await coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope });
  expect(resolvePool.mock.calls.filter(([url]) => String(url).endsWith('/v1/machines/pools/resolve'))).toHaveLength(1);
  if (!ownReceiver || copyProjectFiles) {
    expect(prepare).not.toHaveBeenCalled();
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(committedStarts).toHaveLength(0);
    expect(openRowProgress(kit, rowFor(kit, 'launch')!).reason).toMatchObject({ code: copyProjectFiles ? 'project_files_copy_unavailable' : 'target_unavailable' });
    return;
  }
  expect(outcome).toMatchObject({ state: 'succeeded' });
  expect(sessionInput.enqueue).toHaveBeenCalledOnce();
  expect(sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: remoteSessionId, targetMachineId: receiver,
  }));
  const invocationId = rowFor(kit, 'launch')!.id;
  const creationKey = `workflow:${runId}:${invocationId}`;
  expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ executionTarget: { serverId: 'stable-home', machineId: receiver },
    directory: { kind: 'path', path: '~' } }));
  expect(committedStarts).toEqual([{ invocationId,
    request: expect.objectContaining({ invocationId, input: expect.objectContaining({
      executionTarget: { serverId: 'stable-home', machineId: receiver }, directory: { kind: 'path', path: workerDirectory }, creationKey,
    }) }),
    workspace: expect.objectContaining({ descriptor: expect.objectContaining({ machineId: receiver, directory: workerDirectory }), sessionCreationKey: creationKey }),
  }]);
});

it('refuses an encrypted remote Session on a shared lead before touching the destination, then starts a fresh Run from an own lead', async () => {
  const refused = await startWorkflowWithSelectedFreshSession({ mode: 'e2ee', placement: 'participant',
    lead: 'shared-lead', leadOwner: accountId });
  expectFreshSessionPlacementRefusal(refused, 'workflow_encrypted_remote_session_requires_own_lead');

  const fresh = await startWorkflowWithSelectedFreshSession({ mode: 'e2ee', placement: 'participant',
    lead: 'requesters-lead', leadOwner: 'workflow-requester' });
  expect(fresh.outcome).toMatchObject({ state: 'succeeded' });
  expect(fresh.runId).not.toBe(refused.runId);
  expect(fresh.remote).toHaveBeenCalledOnce();
  expect(fresh.sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: fresh.startedSessionId, targetMachineId: fresh.receiver }));
});

it('constrains an encrypted automatic Pool to the shared Run lead when the lead is eligible', async () => {
  const lead = 'shared-lead';
  const started = await startWorkflowWithSelectedFreshSession({ mode: 'e2ee', placement: 'pool', lead, leadOwner: accountId });
  expect(started.poolRequests).toEqual([expect.objectContaining({ purpose: 'workflow', poolId: started.poolId, allowedMachineIds: [lead] })]);
  expect(started.outcome).toMatchObject({ state: 'succeeded' });
  expect(started.destinationReads).not.toContain(started.receiver);
  expect(started.prepareTarget).not.toHaveBeenCalled();
  expect(started.remote).not.toHaveBeenCalled();
  expect(started.local).toHaveBeenCalledOnce();
  expect(started.sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: started.startedSessionId, targetMachineId: lead }));
});

it('keeps the offline refusal for a named computer', async () => {
  const refused = await startWorkflowWithSelectedFreshSession({ mode: 'plain', placement: 'participant',
    lead: 'requesters-lead', leadOwner: 'workflow-requester', offline: true });
  expect(refused.outcome).toMatchObject({ state: 'interrupted', reason: 'machine_offline' });
  expect(refused.progress.reason).toMatchObject({ code: 'machine_offline' });
  expect(refused.remote).toHaveBeenCalledOnce();
  expect(refused.poolRequests).toEqual([]);
  expect(refused.sessionInput.enqueue).not.toHaveBeenCalled();
});

it('still starts a remote Session owned by the Plain Run requester from a shared lead', async () => {
  const started = await startWorkflowWithSelectedFreshSession({ mode: 'plain', placement: 'participant',
    lead: 'shared-lead', leadOwner: accountId });
  expect(started.outcome).toMatchObject({ state: 'succeeded' });
  expect(started.remote).toHaveBeenCalledOnce();
  expect(started.sessionInput.enqueue).toHaveBeenCalledWith(expect.objectContaining({ sessionId: started.startedSessionId, targetMachineId: started.receiver }));
});

it.each([
  { principal: 'agent', code: 'machine_reach_denied' },
  { principal: 'api', code: 'workflow_api_token_remote_session_requires_lead' },
] as const)('refuses remote fresh Session placement outside the admitted $principal reach before touching the destination', async ({ principal, code }) => {
  const refused = await startWorkflowWithSelectedFreshSession({ mode: 'plain', placement: 'participant',
    lead: 'shared-lead', leadOwner: accountId, principal });
  expectFreshSessionPlacementRefusal(refused, code);
});
