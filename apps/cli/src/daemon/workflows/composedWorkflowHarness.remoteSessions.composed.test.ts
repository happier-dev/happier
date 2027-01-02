import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { createWorkflowRemoteSessionStartup } from './workflowRemoteSessionStartup';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { createWorkflowRunRecoveryReader } from './recovery';
import { deliverMuseToSshGuest, startWorkflowWithSelectedFreshSession, expectFreshSessionPlacementRefusal } from './composedWorkflowHarnessCases.composed.testkit';
import { readSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { AdmitWorkflowSessionCopySource } from './workflowSessionProjectCopy';
import { accountId, agentTarget, currentness, freshSessionRecords, machineId, openRowProgress, projectDirectory, readSessionReadiness, rowFor, sealDirectAccepted, sessionInputBoundary, step, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';


it.skipIf(process.platform === 'win32')('locates Muse installed by its declared recipe in the SSH guest', async () => {
  expect(await deliverMuseToSshGuest('installed')).toMatch(/\/guest\/\.local\/bin\/muse$/u);
});

it('refuses a Project on a third computer when accepting a Run led by this computer', async () => {
  const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [], defaults: { agentTarget, connectedServices: null }, blocks: [step('launch')],
  };
  await expect(sealDirectAccepted({
    runId: randomUUID(), directory: await projectDirectory(), definition, projectMachineId: 'third-computer',
    newSessionPlacement: { kind: 'pool', homeId: 'stable-home', poolId: '11111111-1111-4111-8111-111111111111' },
    projectFiles: { kind: 'copy_once' },
  })).rejects.toThrow('{"code":"invalid_input"}');
});

it.each([
  { ownReceiver: true, copyProjectFiles: false },
  { ownReceiver: false, copyProjectFiles: false },
  { ownReceiver: true, copyProjectFiles: true },
  { ownReceiver: true, copyProjectFiles: true, namedFolder: true },
  { ownReceiver: true, copyProjectFiles: true, approval: true },
  { ownReceiver: true, copyProjectFiles: true, approval: true, stopDuringApproval: true },
])('records a pooled fresh Session on an owned receiver only with a prepared workspace ($ownReceiver, $copyProjectFiles, folder=$namedFolder, approval=$approval, stop=$stopDuringApproval)', async ({ ownReceiver, copyProjectFiles, namedFolder, approval, stopDuringApproval }) => {
  const directory = join(await projectDirectory(), 'project');
  const workerHome = await projectDirectory();
  const workerDirectory = join(workerHome, 'project');
  const copyDirectory = join(workerHome, 'workflow-copy');
  const marker = 'project-marker.txt';
  await Promise.all([mkdir(directory), mkdir(workerDirectory)]);
  await Promise.all([
    writeFile(join(directory, marker), 'admitted Project'),
    writeFile(join(workerDirectory, marker), 'unrelated Project on receiver'),
  ]);
  const runId = '41414141-4141-4141-8141-414141414149';
  const remoteSessionId = 'owned-pool-session';
  const sessionInput = sessionInputBoundary({}, { sessionId: remoteSessionId });
  const receiver = 'worker-computer';
  const poolId = '11111111-1111-4111-8111-111111111111';
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget, connectedServices: null },
    blocks: [step('launch', namedFolder ? { execution: { conversation: { kind: 'fresh',
      directory: { kind: 'devcontainerWorkspace' } } } } : {})] };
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
  const prepare = vi.fn(async () => ({ ok: true as const, preparedTarget: { ok: true as const,
    directory: copyProjectFiles ? copyDirectory : workerDirectory,
    directoryKind: copyProjectFiles ? 'managed' as const : 'path' as const,
    directoryCreationRequired: copyProjectFiles, checkout: null } }));
  const committedStarts: unknown[] = [];
  const filesSeenBySession: string[] = [];
  let admitCopy: AdmitWorkflowSessionCopySource | undefined;
  let admittedCopy: Parameters<AdmitWorkflowSessionCopySource>[0] | undefined;
  const remote: NonNullable<Parameters<typeof workflowDaemonProcess>[0]['remoteSessionStartup']> = async request => {
    const row = rowFor(kit, 'launch')!;
    committedStarts.push({ request, workspace: openRowProgress(kit, row).workspace, invocationId: row.id });
    const destination = request.input.directory;
    let path: string;
    if (copyProjectFiles) {
      expect(destination).toEqual({ kind: 'managed' });
      const requestId = request.context.actionRequestId!;
      const scope = readSessionStartCopySourceV1(request.input, requestId);
      if (!scope) throw new Error('Expected the signed Project copy scope');
      if (approval) expect(row.lifecycle).toBe('waiting_for_approval');
      admittedCopy = { accountId, runId, invocationId: row.id, requestId, scope };
      expect(admitCopy?.(admittedCopy)).toBeDefined();
      expect(admitCopy?.({ ...admittedCopy, accountId: 'other-account' })).toBeUndefined();
      expect(admitCopy?.({ ...admittedCopy, runId: randomUUID() })).toBeUndefined();
      expect(admitCopy?.({ ...admittedCopy, scope: { ...scope, target: { ...scope.target, machineId: 'third-computer' } } })).toBeUndefined();
      expect(admitCopy?.({ ...admittedCopy, scope: { ...scope, source: { ...scope.source, rootPath: workerDirectory } } })).toBeUndefined();
      // The remote computer's file transport is exercised separately. This boundary uses only the locally admitted source.
      path = copyDirectory;
      await mkdir(path);
      await writeFile(join(path, marker), await readFile(join(scope.source.rootPath, marker), 'utf8'));
    } else {
      if (destination?.kind !== 'path') throw new Error('Expected the committed Session directory');
      path = destination.path;
    }
    filesSeenBySession.push(await readFile(join(path, marker), 'utf8'));
    const session = createSessionRecordFixture({ id: remoteSessionId, active: true, encryptionMode: 'plain',
      machineId: receiver, metadata: JSON.stringify({ machineId: receiver, path,
        claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) });
    freshSessionRecords.set(session.id, session);
    return session.id;
  };
  const approvalPending = Promise.withResolvers<void>();
  const approve = Promise.withResolvers<void>();
  const stop = new AbortController();
  const cancel = vi.fn<Parameters<typeof createWorkflowRemoteSessionStartup>[0]['cancel']>()
    .mockResolvedValueOnce({ kind: 'unsupported' })
    .mockResolvedValueOnce({ kind: 'requested' });
  const remoteStartup = approval ? createWorkflowRemoteSessionStartup({
    cancel,
    accountId,
    dispatch: async request => {
      const now = Date.now();
      const scope = { accountId, machineId: receiver };
      const operationId = 'approval-start';
      const operation = { version: 1, title: 'Start Session', operationId, revision: 1, actionId: 'session.spawn_new',
        state: 'running', scope, requestId: request.input.creationKey, createdAt: now, startedAt: now, cancellation: 'supported' };
      observeApprovalOperation = async (mode, signal) => {
        if (mode === 'terminal') {
          approvalPending.resolve();
          await approve.promise;
          signal?.throwIfAborted();
          const sessionId = await remote(request);
          return { kind: 'found', operation: ActionOperationSnapshotV1Schema.parse({ ...operation,
            revision: 3, state: 'succeeded', settledAt: now, result: { type: 'success', disposition: 'created',
              sessionId, executionTarget: request.input.executionTarget, organizationPlacement: { sectionId: null, tagIds: [] },
              initialInput: { status: 'notRequested' } },
          }) };
        }
        return { kind: 'found', operation: ActionOperationSnapshotV1Schema.parse(mode === 'review' ? { ...operation,
          revision: 2, progress: { kind: 'phase', phase: 'waiting_for_approval', label: 'Waiting for approval',
            approval: { kind: 'approval_request_created', artifactId: 'review-start', actionId: 'session.spawn_new' } } } : operation) };
      };
      return { ok: true, result: { status: 'accepted', machineId: receiver, operationId } };
    },
    observe: async (_, mode, signal) => await observeApprovalOperation!(mode, signal),
    discover: async () => null,
  }) : remote;
  type ObserveStartup = Parameters<typeof createWorkflowRemoteSessionStartup>[0]['observe'];
  let observeApprovalOperation: ((mode: Parameters<ObserveStartup>[1], signal?: AbortSignal) => ReturnType<ObserveStartup>) | undefined;
  const coordinate = workflowDaemonProcess({ storage: kit, directory, sessionInput, remoteSessionStartup: remoteStartup, prepareFreshSessionTarget: prepare });
  const pending = coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: currentness, acceptedEnvelope,
    signal: stop.signal, registerSessionCopySource: admit => { admitCopy = admit; } });
  if (approval) {
    await Promise.race([approvalPending.promise, pending]);
    try {
      expect(rowFor(kit, 'launch')?.lifecycle).toBe('waiting_for_approval');
      if (stopDuringApproval) {
        await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
          .resolves.toMatchObject({ intent: 'cancel_requested' });
        stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      }
    } finally {
      approve.resolve();
    }
  }
  const outcome = await pending;
  if (stopDuringApproval) {
    expect(outcome).toMatchObject({ state: 'cancelled' });
    expect(cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ machineId: receiver, operationId: 'approval-start' }));
    const launch = rowFor(kit, 'launch')!;
    expect(launch.lifecycle).toBe('cancel_requested');
    expect(openRowProgress(kit, launch).reason).toMatchObject({ code: 'session_input_cancelled',
      failureCause: { phase: 'workflow.session_startup_stop', errorCode: 'unsupported' } });
    expect(sessionInput.enqueue).not.toHaveBeenCalled();

    expect(kit.run().workflowCustodyState).toBe('pending');
    const retained = await observeApprovalOperation?.('get');
    if (retained?.kind !== 'found') throw new Error('Expected the retained startup operation');
    const terminal = ActionOperationSnapshotV1Schema.parse({ ...retained.operation,
      revision: 3, state: 'cancelled', settledAt: Date.now() });
    let wasRetried = false;
    const recovery = createWorkflowRunRecoveryReader({
      accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
      storage: { execute: (operation, options) => operation.operation === 'recovery.list'
        ? Promise.resolve({ candidates: [{ run: kit.run(), parentAttempt: 0 }] }) : kit.execute(operation, options) },
      reconcileInvocation: createWorkflowInvocationRecoveryObserver({
        credentials: { token: 'token', encryption: null }, machineId,
        actionExecutor: { execute: async () => { throw new Error('Startup must not be replayed'); } },
        nativeActionOperations: {
          get: async () => wasRetried ? { kind: 'found', operation: terminal } : retained,
          cancel: async target => {
            const response = await cancel(target);
            wasRetried = true;
            return response;
          },
          wait: async () => ({ kind: 'found', operation: terminal }),
        },
      }),
    });
    await recovery('startup');
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(cancel.mock.calls[0]).toEqual(cancel.mock.calls[1]);
    await vi.waitFor(() => expect(rowFor(kit, 'launch')?.lifecycle).toBe('cancelled'));
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    return;
  }
  expect(resolvePool.mock.calls.filter(([url]) => String(url).endsWith('/v1/machines/pools/resolve'))).toHaveLength(1);
  if (!ownReceiver || namedFolder) {
    expect(prepare).not.toHaveBeenCalled();
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(committedStarts).toHaveLength(0);
    expect(openRowProgress(kit, rowFor(kit, 'launch')!).reason).toMatchObject({ code: namedFolder ? 'project_files_copy_unavailable' : 'target_unavailable' });
    return;
  }
  const progress = openRowProgress(kit, rowFor(kit, 'launch')!);
  expect({ state: outcome.state, reason: progress.reason, filesSeenBySession }).toMatchObject({
    state: 'succeeded',
    filesSeenBySession: [copyProjectFiles ? 'admitted Project' : 'unrelated Project on receiver'],
  });
  if (copyProjectFiles) {
    expect(await readFile(join(workerDirectory, marker), 'utf8')).toBe('unrelated Project on receiver');
    const descriptor = progress.workspace?.descriptor;
    expect(descriptor).toMatchObject({ machineId: receiver });
    expect(descriptor?.directory).toBe(copyDirectory);
    expect(admittedCopy && admitCopy?.(admittedCopy)).toBeUndefined();
    expect(committedStarts).toEqual([expect.objectContaining({
      request: expect.objectContaining({ input: expect.objectContaining({
        directory: { kind: 'managed' },
      }) }),
      workspace: progress.workspace,
    })]);
    return;
  }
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
