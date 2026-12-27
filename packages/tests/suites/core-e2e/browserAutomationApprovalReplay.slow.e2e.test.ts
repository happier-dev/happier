import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';

import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalQueueListResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';

const run = createRunDirs({ runLabel: 'browser-approval-replay' });

it.each(['plain', 'encrypted'] as const)('a Browser click in separate Agent turns shares its approval (%s)', async mode => {
  const testDir = run.testDir(mode);
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(mode === 'plain' ? {
      daemonAuthentication: 'existing-terminal',
      serverEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    } : {}),
  });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount('browser-owner', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  const machine = await home.enrollDaemon(owner);
  await owner.withPersonActionClient(async executeAsPerson => {
    const agent = await startSessionMcpAgent({
      testDir, directory: machine.workspaceDir, daemonState: machine.daemon.state, executeAsPerson,
    });
    const input = {
      v: 1, automationRequestId: randomUUID(), browserSessionId: agent.sessionId,
      viewId: 'unopened-fixture-view', navigationGeneration: 1, requestedBy: 'agent',
      requesterRef: { kind: 'agent', id: agent.sessionId }, actionKind: 'click',
      payload: { locator: '#submit' }, timeoutMs: 15000,
    };
    const click = () => agent.execute('browser.automation.click', input);
    const first = await click();
    expect(first).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    if (!first.ok) throw new Error(first.errorCode);
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(first.result);

    // The test agent sends a new person-authored Session message for each call.
    const repeat = await click();
    expect(repeat, JSON.stringify(repeat)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId },
    });
    const queue = await executeAsPerson('approval.request.list', { actionId: 'browser.automation.click', status: 'open' });
    if (!queue.ok) throw new Error(queue.errorCode);
    expect(ApprovalQueueListResultV1Schema.parse(queue.result).items.map(item => item.artifactId)).toEqual([artifactId]);

    expect(await executeAsPerson('approval.request.decide', {
      artifactId, decision: 'reject', sessionId: agent.sessionId,
    })).toMatchObject({ ok: true, result: { status: 'rejected' } });
    expect(await click()).toMatchObject({ ok: false, errorCode: 'approval_rejected' });
    const other = await agent.execute('browser.automation.click', { ...input, payload: { locator: '#other' } });
    expect(other).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    if (!other.ok) throw new Error(other.errorCode);
    expect(ActionApprovalRequestCreatedResultSchema.parse(other.result).artifactId).not.toBe(artifactId);
  });
});
