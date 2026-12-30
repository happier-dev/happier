import { expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';
import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';

it.each([
  ['receiving', 'active'],
  ['different', 'active'],
  ['receiving', 'retired'],
  ['different', 'retired'],
] as const)('settles an approved MCP Action on the %s Worker with an %s registry', async (receiver, registryState) => {
  let stored: TargetActionApprovalRequestV1 | null = null;
  let effects = 0;
  let receipts = 0;
  const worker = { machineId: 'worker-machine', installationId: 'worker-installation' };
  const placement = { serverId: 'home', machineId: worker.machineId };
  let currentPlacement = placement;
  const runtime = createExternalActionRuntime('global', 'acme.worker-capture', context => {
    if (context.requesterAccount?.accountId !== 'alice' || context.chosenMachine?.machineId !== worker.machineId) {
      throw new PluginError({ code: 'capture_source_unavailable' });
    }
    expect(context.chosenMachine).toEqual({ ...worker, serverIdentityId: 'srv_home' });
    effects += 1;
  }, undefined, () => currentPlacement, undefined, undefined, 'writesRemote', undefined, { surfaces: ['mcp'] });
  const lease = { registry: runtime, source: 'ephemeral' as const, durableRevision: -1, release: async () => {} };
  const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => lease,
    requestCurrentIntent: createTargetActionCurrentIntentAdapter({
      create: async request => { stored = request; return { artifactId: 'worker-capture-approval' }; }, read: async () => stored,
    }) });
  // Installation, Home currentness and Artifact persistence are host boundaries.
  const replay = createDaemonExternalActionContributedApprovalReplay({
    credentials: { token: 'fixture-token', encryption: null },
    acquireRuntimeRegistryLease: async () => ({
      ...lease,
      release: async () => {
        // A retired registry can reject on final release when plugin cleanup fails.
        if (registryState === 'retired') throw new Error('Plugin cleanup failed');
      },
    }),
    isApprovalExecutionOriginCurrent: async () => true,
    readInstallationIdentity: () => ({ version: 1, installationId: worker.installationId, createdAt: 1,
      publicKey: Buffer.alloc(32).toString('base64url'), privateKey: Buffer.alloc(64).toString('base64url') }),
    targetActionApprovals: { targetActionApprovalsGet: async () => stored,
      targetActionApprovalsUpdate: async ({ request }) => {
        stored = TargetActionApprovalRequestV1Schema.parse(request);
        if (stored.execution) receipts += 1;
        return { ok: true };
      } },
  });
  const executor = createActionExecutor({ invokeContributedAction: invoke, approvalsGet: async () => stored, targetActionApprovalReplay: replay });
  try {
    expect(await executor.execute('action.invoke', { action: { pluginId: 'acme.worker-capture', localId: 'inspect' }, input: {} }, {
      surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' }, runtimeAccountId: 'alice',
      serverId: 'home', serverIdentityId: 'srv_home', actionRequestId: 'worker-capture-request',
      executionRunTargetMachineId: worker.machineId,
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(stored).toMatchObject({ replayPlacement: placement });
    if (receiver === 'different') currentPlacement = { ...placement, machineId: 'some-other-worker' };
    const result = await replay({ artifactId: 'worker-capture-approval', decision: 'approve' });
    expect(result, JSON.stringify(result)).toMatchObject(receiver === 'receiving'
      ? { ok: true, result: { status: 'executed', execution: { ok: true } } }
      : { ok: false, errorCode: 'plugin_action_execution_origin_mismatch' });
    expect(stored).toMatchObject(receiver === 'receiving'
      ? { status: 'executed', execution: { ok: true, effectAttempted: true } }
      : { status: 'failed', execution: { ok: false, errorCode: 'plugin_action_execution_origin_mismatch' } });
    expect(receipts).toBe(1);
    expect(effects).toBe(receiver === 'receiving' ? 1 : 0);
  } finally { await runtime.dispose(); }
});
