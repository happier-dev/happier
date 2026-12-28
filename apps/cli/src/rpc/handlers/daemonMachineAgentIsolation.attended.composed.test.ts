import '@/daemon/agentIsolation/agentIsolationTailscaleOs.testkit';
import { expect, it, vi } from 'vitest';
import { MachineAgentIsolationPreviewResultV1Schema, MachineAgentIsolationSetResultV1Schema,
  readMachineAgentIsolationPolicyV1, type MachineAgentIsolationPolicyV1, type MachineAgentIsolationStatusV1 } from '@happier-dev/protocol';
import { readActionOperationTaskQuestionV1 } from '@happier-dev/protocol/actions/operations/taskQuestionV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createCapabilitiesService } from '@/capabilities/service';
import { createSystemTasksCapability } from '@/capabilities/registry/toolSystemTasks';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { assertHostRequesterExecutionAdmissionForHost } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations';
import { createAgentIsolationEffectsBoundary } from '@/daemon/agentIsolation/agentIsolationEffects.testkit';
import { registerDaemonMachineAgentIsolationRpcHandlers } from './daemonMachineAgentIsolation';

type Turn = Readonly<{
  policy(): MachineAgentIsolationPolicyV1;
  status(): MachineAgentIsolationStatusV1;
  native: ReturnType<typeof createAgentIsolationEffectsBoundary>;
  request: Promise<unknown>;
  setSessions(count: number): void;
  answer(password: string, actorAccountId?: string): Promise<unknown>;
  cancel(): Promise<unknown>;
  /** The App reloads or closes as soon as the administrator work changes the computer. */
  leaveDuringSetup(): void;
  /** What the App reads when it is opened again. */
  outcome(): Promise<unknown>;
  /** The launch owner's decision for the owner's Agent, from the policy and status the Machine now publishes. */
  agentStarts(): boolean;
}>;

/** Ask: the review needs no password; the confirmed change waits with its question open. */
async function confirmUnderAsk(memberProvisioning: 'linuxUsersV1' | undefined, run: (turn: Turn) => Promise<void>, sessions = 0,
  sessionsDuringSetup = sessions): Promise<void> {
  const target = { serverId: 'home', machineId: 'guest', installationId: 'installation', custodianAccountId: 'owner' };
  let policy: MachineAgentIsolationPolicyV1 = { enabled: false };
  let status: MachineAgentIsolationStatusV1 = { kind: 'disabled' };
  let metadataVersion = 5;
  let sessionsToReplace = sessions;
  let onMutation: (() => void) | undefined;
  const runtime = createHostActionOperationRuntime({ serverId: target.serverId, machineId: target.machineId,
    custodyBinding: { serverId: target.serverId, installationId: target.installationId },
    resolveAccountId: async () => target.custodianAccountId });
  const native: ReturnType<typeof createAgentIsolationEffectsBoundary> = createAgentIsolationEffectsBoundary({ onMutation: () => onMutation?.(), installationId: target.installationId,
    installedCli: '/opt/happier/cli/current/happier', readRoots: () => [], readSessionsToReplace: () => native.mutations.length > 0 ? Math.max(sessionsToReplace, sessionsDuringSetup) : sessionsToReplace,
    publishStatus: async next => { status = next; }, adminAccess: { version: 1, mode: 'ask', administratorUsername: 'operator' } });
  const lifetime = new AbortController();
  const context: RpcHandlerContext = { signal: lifetime.signal, callerAuthority: 'present_user',
    transportRequestId: 'turn-on-under-ask', machineAdmission: { actorAccountId: target.custodianAccountId,
      custodianAccountId: target.custodianAccountId, machineId: target.machineId, installationId: target.installationId,
      role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => !lifetime.signal.aborted };
  const rpc = new RpcHandlerManager({ scopePrefix: target.machineId, localMachineId: target.machineId,
    encryptionMode: 'plain', logger() {}, authorizeRequest: async () => ({ ok: true }) });
  registerDaemonMachineAgentIsolationRpcHandlers(rpc, { target: () => target,
    readCanonicalHomeServerIdentityId: () => target.serverId,
    read: () => ({ ...policy, status }),
    effects: { ...native.effects, backend: undefined }, runActionOperation: runtime.runActionOperation,
    captureMetadataPort: () => ({ read: async () => ({ status: 'ready', metadata: { agentIsolation: policy }, metadataVersion }),
      compareAndSwap: async input => {
        const parsed = readMachineAgentIsolationPolicyV1(input.metadata);
        if (parsed.status !== 'ready') throw new Error('Expected policy');
        policy = parsed.policy; metadataVersion++;
        return { status: 'applied', metadataVersion, metadata: input.metadata };
      } }) });
  const desired = { serverId: target.serverId, machineId: target.machineId, enabled: true,
    ...(memberProvisioning ? { memberProvisioning } : {}) };
  const review = MachineAgentIsolationPreviewResultV1Schema.parse(
    await rpc.invokeLocal('machines.agentIsolation.preview', desired,
      { rpcContext: context, localActionContext: { actionRequestId: 'review-under-ask' } }));
  expect(review).toMatchObject({ kind: 'ready', policy: { enabled: false }, plan: { requiresAdmin: true } });
  if (review.kind !== 'ready') throw new Error('Expected a review');
  expect(native.launches).toEqual([]);

  const request = rpc.invokeLocal('machines.agentIsolation.set', { ...desired, expectedPolicy: review.policy,
    expectedMetadataVersion: review.metadataVersion, expectedPlanDigest: review.plan.planDigest,
  }, { signal: lifetime.signal, rpcContext: context, localActionContext: { actionRequestId: context.transportRequestId } });
  const tasks = getLiveSystemTasksRunnerAdapter();
  try {
    const question = await vi.waitFor(async () => {
      const row = (await runtime.handlers.listV2({}, context)).items[0];
      const question = row && readActionOperationTaskQuestionV1(row);
      expect(question?.prompt).toEqual({ kind: 'sudo.password', adminUsername: 'operator' });
      return question!;
    });
    const capability = createCapabilitiesService({ capabilities: [createSystemTasksCapability(tasks)],
      checklists: { 'new-session': [], 'machine-details': [] }, buildContext: async () => ({ cliSnapshot: null }) });
    await run({ policy: () => policy, status: () => status, native, request, setSessions: count => { sessionsToReplace = count; },
      outcome: async () => (await runtime.handlers.listV2({}, { ...context, signal: new AbortController().signal, verifyMachineAdmissionCurrent: async () => true })).items[0],
      leaveDuringSetup: () => { onMutation = () => lifetime.abort(); },
      answer: (password, actorAccountId = target.custodianAccountId) => capability.invoke({ id: 'tool.systemTasks', method: 'respond',
        params: { taskId: question.id, expectedPromptKind: 'sudo.password', answer: { password } } },
      { machineSystemTaskResponse: { admission: { ...context.machineAdmission!, actorAccountId },
        callerAuthority: context.callerAuthority, signal: lifetime.signal, verifyCurrent: context.verifyMachineAdmissionCurrent! } }),
      cancel: async () => {
        const row = (await runtime.handlers.listV2({}, context)).items[0]!;
        return await runtime.handlers.cancel({ operationId: row.operationId }, context);
      },
      agentStarts: () => {
        try {
          assertHostRequesterExecutionAdmissionForHost({ identity: { kind: 'isolated', separationRequired: false, requester: {
            homeServerIdentityId: target.serverId, accountId: target.custodianAccountId } },
          snapshot: { ...policy, status, workspaceRoots: [] } });
          return true;
        } catch { return false; }
      } });
    expect(native.boundaryFailures).toEqual([]);
  } finally {
    lifetime.abort();
    await request.catch(() => undefined);
  }
}

const itOnLinux = it.skipIf(process.platform !== 'linux');

itOnLinux.each([undefined, 'linuxUsersV1'] as const)(
  'reviews and turns on separate Agent users with one administrator password (%s)', async memberProvisioning => {
    await confirmUnderAsk(memberProvisioning, async turn => {
      expect(await turn.answer('one-use-password', 'other')).toMatchObject({ ok: false, error: { code: 'permission_denied' } });
      expect(turn.native.mutations).toEqual([]);
      expect(await turn.answer('one-use-password')).toMatchObject({ ok: true });
      expect(MachineAgentIsolationSetResultV1Schema.parse(await turn.request)).toMatchObject({ kind: 'accepted' });
      expect(turn.policy()).toEqual({ enabled: true, ...(memberProvisioning ? { memberProvisioning } : {}) });
      expect(turn.native.mutations.length).toBeGreaterThan(0);
      // One password reaches the root check, the change and its settlement.
      expect(turn.native.launches).toHaveLength(1);
    });
  });

itOnLinux('finishes the admitted setup when the App is closed or reloaded meanwhile', async () => {
  await confirmUnderAsk(undefined, async turn => {
    turn.leaveDuringSetup();
    expect(await turn.answer('one-use-password')).toMatchObject({ ok: true });
    await turn.request.catch(() => undefined);
    await vi.waitFor(() => expect(turn.policy()).toEqual({ enabled: true }));
    expect(turn.native.mutations.length).toBeGreaterThan(1);
    // A later visit reads the finished setup from the kept operation.
    await vi.waitFor(async () => expect(await turn.outcome()).toMatchObject({ state: 'succeeded' }));
    expect(turn.status().kind).not.toBe('applying');
  });
});

itOnLinux.each(['wrong password', 'cancel'] as const)(
  'keeps Agents starting as before while the administrator is asked and after %s', async ending => {
    await confirmUnderAsk(undefined, async turn => {
      expect(turn.agentStarts()).toBe(true);
      if (ending === 'cancel') await turn.cancel();
      else await turn.answer('mistyped');
      await turn.request.catch(() => undefined);
      expect(turn.policy()).toEqual({ enabled: false });
      expect(turn.status()).toEqual({ kind: 'disabled' });
      expect(turn.agentStarts()).toBe(true);
      expect(turn.native.mutations).toEqual([]);
    });
  });

itOnLinux.each([
  { change: 'ends', count: 1 },
  { change: 'starts', count: 3 },
])('accepts when a Session $change while the administrator is asked', async ({ count }) => {
  await confirmUnderAsk(undefined, async turn => {
    turn.setSessions(count);
    expect(await turn.answer('one-use-password')).toMatchObject({ ok: true });
    expect(MachineAgentIsolationSetResultV1Schema.parse(await turn.request)).toMatchObject({ kind: 'accepted' });
    expect(turn.policy().enabled).toBe(true);
    expect(turn.native.mutations.length).toBeGreaterThan(0);
  }, 2);
});

itOnLinux('publishes the accepted policy when a Session starts while the setup runs', async () => {
  await confirmUnderAsk(undefined, async turn => {
    expect(await turn.answer('one-use-password')).toMatchObject({ ok: true });
    expect(MachineAgentIsolationSetResultV1Schema.parse(await turn.request)).toMatchObject({ kind: 'accepted' });
    expect(turn.native.mutations.length).toBeGreaterThan(0);
    expect(turn.policy()).toEqual({ enabled: true });
    expect(turn.status()).toEqual({ kind: 'applying', phase: 'runtime_replacement' });
  }, 0, 1);
});

itOnLinux('publishes the administrator question under the request the App waits for when the Home relays the change', async () => {
  const target = { serverId: 'home', machineId: 'guest', installationId: 'installation', custodianAccountId: 'owner' };
  const machineAdmission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: target.machineId,
    installationId: target.installationId, role: 'manage', encryptionMode: 'plain' } as const;
  const native = createAgentIsolationEffectsBoundary({ installationId: target.installationId,
    installedCli: '/opt/happier/cli/current/happier', readRoots: () => [], readSessionsToReplace: () => 0,
    publishStatus: async () => {}, adminAccess: { version: 1, mode: 'ask', administratorUsername: 'operator' } });
  const runtime = createHostActionOperationRuntime({ serverId: target.serverId, machineId: target.machineId,
    custodyBinding: { serverId: target.serverId, installationId: target.installationId },
    resolveAccountId: async () => target.custodianAccountId });
  const rpc = new RpcHandlerManager({ scopePrefix: target.machineId, localMachineId: target.machineId,
    encryptionMode: 'plain', logger() {}, authorizeRequest: async () => ({ ok: true }) });
  registerDaemonMachineAgentIsolationRpcHandlers(rpc, { target: () => target,
    readCanonicalHomeServerIdentityId: () => target.serverId, read: () => ({ enabled: false, status: { kind: 'disabled' } }),
    effects: { ...native.effects, backend: undefined }, runActionOperation: runtime.runActionOperation,
    captureMetadataPort: () => ({
      read: async () => ({ status: 'ready', metadata: { agentIsolation: { enabled: false } }, metadataVersion: 5 }),
      compareAndSwap: async () => { throw new Error('Nothing is saved before the administrator answers'); } }) });
  const relay = (action: string, params: unknown, requestId: string, operationPresentationRequestId?: string) =>
    rpc.handleRequest({ method: `${target.machineId}:${action}`, params, requestId, machineAdmission,
      callerAuthority: 'present_user', ...(operationPresentationRequestId ? { operationPresentationRequestId } : {}),
    }, undefined, 'authenticated_home_socket');
  const desired = { serverId: target.serverId, machineId: target.machineId, enabled: true };
  const review = MachineAgentIsolationPreviewResultV1Schema.parse(
    await relay('machines.agentIsolation.preview', desired, 'rpc_review'));
  if (review.kind !== 'ready') throw new Error('Expected a review');
  const change = relay('machines.agentIsolation.set', { ...desired, expectedPolicy: review.policy,
    expectedMetadataVersion: review.metadataVersion, expectedPlanDigest: review.plan.planDigest }, 'rpc_change', 'app-request');
  const scope = { accountId: target.custodianAccountId, machineId: target.machineId };
  try {
    const asking = await vi.waitFor(() => {
      const operation = runtime.store.list({ ...scope, states: ['running'] }).items[0];
      expect(operation && readActionOperationTaskQuestionV1(operation)?.prompt)
        .toEqual({ kind: 'sudo.password', adminUsername: 'operator' });
      return operation!;
    });
    expect(asking.requestId).toBe('app-request');
  } finally {
    rpc.cancelTransportRequests();
    await change.catch(() => undefined);
  }
});
