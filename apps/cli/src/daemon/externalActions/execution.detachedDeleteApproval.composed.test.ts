import { afterEach, expect, it, vi } from 'vitest';

import { readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';

import { createHarness, resetFilesystemApprovalSocketBoundary } from './executeExternalAction.filesystemApprovals.testkit';

afterEach(() => {
  vi.restoreAllMocks();
  resetFilesystemApprovalSocketBoundary();
  resetServerFeaturesClientForTests();
});

const input = { machineId: 'machine', runId: 'run_7cf114df-f563-4d23-876b-6add19072fac' };
const requestId = 'd04a6eb8-6299-4ce9-95bd-41a2cd5ae090';

it('opens an approval for the first signed delete of exact detached Run history', async () => {
  const h = await createHarness('session.delete', 'default');
  try {
    const result = await h.run(input, 'cli', false, 'account_automation', 'session.delete', requestId);
    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(await h.approval()).toMatchObject({ status: 'open', actionId: 'session.delete', actionArgs: input,
      executionOriginV1: { requestId, target: { kind: 'machine', machineId: input.machineId } } });
  } finally { await h.close(); }
}, 120_000);

it('takes the first signed delete through its CLI approval decision', async () => {
  const h = await createHarness('session.delete', 'default', false, 'srv_n2', undefined, false, false,
    { authentication: 'account' });
  try {
    await retainExecutionRunState({
      runId: input.runId, sessionId: null, callId: 'call', sidechainId: 'sidechain', depth: 0, intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codebuddy' }, backendId: 'codebuddy', instructions: '',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      status: 'failed', startedAtMs: 1, finishedAtMs: 2,
      requesterWorkAttributionV1: { serverId: 'srv_n2', accountId: 'account', machineId: input.machineId,
        installationId: h.installation.installationId },
    });
    const beforeApproval = vi.fn();
    const result = await h.runPublicCli(input, 'session.delete', { yes: true, beforeApproval, machineId: input.machineId, requestId });
    expect(beforeApproval).toHaveBeenCalled();
    const approval = await h.approval();
    const diagnostic = approval.execution?.ok === false ? approval.execution.errorCode : undefined;
    const rpcErrorCodes = h.rpcOutcomes.flatMap(outcome =>
      outcome && typeof outcome === 'object' && 'errorCode' in outcome ? [outcome.errorCode] : []);
    expect({ output: result, state: approval.status, diagnostic }, JSON.stringify(rpcErrorCodes))
      .toMatchObject({ output: { ok: true, data: { success: true } }, state: 'executed' });
    expect(await readRetainedExecutionRunRecord(input.runId)).toBeNull();
  } finally { await h.close(); }
}, 120_000);
