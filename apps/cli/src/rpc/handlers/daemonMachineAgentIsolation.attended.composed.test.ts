import '@/daemon/agentIsolation/agentIsolationTailscaleOs.testkit';
import { expect, it, vi } from 'vitest';
import { MachineAgentIsolationPreviewResultV1Schema, MachineAgentIsolationSetResultV1Schema,
  readMachineAgentIsolationPolicyV1, type MachineAgentIsolationPolicyV1 } from '@happier-dev/protocol';
import { readActionOperationTaskQuestionV1 } from '@happier-dev/protocol/actions/operations/taskQuestionV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createCapabilitiesService } from '@/capabilities/service';
import { createSystemTasksCapability } from '@/capabilities/registry/toolSystemTasks';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations';
import { createAgentIsolationEffectsBoundary } from '@/daemon/agentIsolation/agentIsolationEffects.testkit';
import { registerDaemonMachineAgentIsolationRpcHandlers } from './daemonMachineAgentIsolation';

/** Ask reviews without attendance and asks for the administrator password once, for the confirmed change. */
it.skipIf(process.platform !== 'linux').each([undefined, 'linuxUsersV1'] as const)(
  'reviews and turns on separate Agent users with one administrator password (%s)', async memberProvisioning => {
  const target = { serverId: 'home', machineId: 'guest', installationId: 'installation', custodianAccountId: 'owner' };
  let policy: MachineAgentIsolationPolicyV1 = { enabled: false };
  let metadataVersion = 5;
  const runtime = createHostActionOperationRuntime({ serverId: target.serverId, machineId: target.machineId,
    custodyBinding: { serverId: target.serverId, installationId: target.installationId },
    resolveAccountId: async () => target.custodianAccountId });
  const native = createAgentIsolationEffectsBoundary({ installationId: target.installationId,
    installedCli: '/opt/happier/cli/current/happier', readRoots: () => [], readSessionsToReplace: () => 0,
    publishStatus: async () => {}, adminAccess: { version: 1, mode: 'ask', administratorUsername: 'operator' } });
  const lifetime = new AbortController();
  const context: RpcHandlerContext = { signal: lifetime.signal, callerAuthority: 'present_user',
    transportRequestId: 'turn-on-under-ask', machineAdmission: { actorAccountId: target.custodianAccountId,
      custodianAccountId: target.custodianAccountId, machineId: target.machineId, installationId: target.installationId,
      role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
  const rpc = new RpcHandlerManager({ scopePrefix: target.machineId, localMachineId: target.machineId,
    encryptionMode: 'plain', logger() {}, authorizeRequest: async () => ({ ok: true }) });
  registerDaemonMachineAgentIsolationRpcHandlers(rpc, { target: () => target,
    readCanonicalHomeServerIdentityId: () => target.serverId,
    read: () => ({ ...policy, status: { kind: 'disabled' } }),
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
  if (review.kind !== 'ready') return;
  expect(native.launches).toEqual([]);

  const request = rpc.invokeLocal('machines.agentIsolation.set', { ...desired, expectedPolicy: review.policy,
    expectedMetadataVersion: review.metadataVersion, expectedPlanDigest: review.plan.planDigest,
  }, { rpcContext: context, localActionContext: { actionRequestId: context.transportRequestId } });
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
    const reply = (actorAccountId: string) => capability.invoke({ id: 'tool.systemTasks', method: 'respond',
      params: { taskId: question.id, expectedPromptKind: 'sudo.password', answer: { password: 'one-use-password' } } },
    { machineSystemTaskResponse: { admission: { ...context.machineAdmission!, actorAccountId },
      callerAuthority: context.callerAuthority, signal: lifetime.signal, verifyCurrent: context.verifyMachineAdmissionCurrent! } });
    expect(await reply('other')).toMatchObject({ ok: false, error: { code: 'permission_denied' } });
    expect(native.mutations).toEqual([]);
    expect(await reply(target.custodianAccountId)).toMatchObject({ ok: true });
    const applied = MachineAgentIsolationSetResultV1Schema.parse(await request);
    expect(applied).toMatchObject({ kind: 'accepted' });
    expect(policy).toEqual({ enabled: true, ...(memberProvisioning ? { memberProvisioning } : {}) });
    expect(native.mutations.length).toBeGreaterThan(0);
    // One password reaches the root check, the change and its settlement.
    expect(native.launches).toHaveLength(1);
    expect(native.boundaryFailures).toEqual([]);
  } finally {
    lifetime.abort();
    await request.catch(() => undefined);
  }
});
