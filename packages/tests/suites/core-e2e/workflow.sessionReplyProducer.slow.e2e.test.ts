import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { SESSION_INPUT_RESULT_GET_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionInputResultGetResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputResultV1';
import {
  WorkflowInvocationListResultV1Schema,
  WorkflowRunStartResultV1Schema,
  WorkflowRunWaitResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import { expect, it, onTestFinished } from 'vitest';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

it('retains the native OpenCode rate limit from the first Session Send in Workflow History', async () => {
  const modelId = 'fixture/rate-limited-model';
  const prompt = 'Report the selected Workflow build outcome.';
  const testDir = run.testDir('workflow-opencode-rate-limit');
  const bin = join(testDir, 'bin');
  await mkdir(bin, { recursive: true });
  await writeOpenCodeResponsesBoundary(bin, { rateLimitedModelId: modelId });
  const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  // Keep the first turn's repository checkpoint out of the checkout that holds the run logs.
  const workspace = await createTempDirHandle({ prefix: 'happier-e2e-session-' });
  onTestFinished(workspace.cleanup);
  const fixture = await startFinJourneyFixture({ testDir, serverEnv: features });
  console.info('[workflow-reply-journey] Home ready');
  let client: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
  onTestFinished(async () => { try { await client?.close(); } finally { await fixture.stop(); } });
  const owner = await fixture.createAccount('workflow-provider-refusal', { enrollPqRecovery: true });
  await fixture.claimHomeOwner(owner);
  console.info('[workflow-reply-journey] Account enrolled');
  const machine = await fixture.enrollDaemon(owner, { recoverMachineContentRoot: true, env: { ...features, HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') } });
  console.info('[workflow-reply-journey] Machine recovered');
  const ui = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl,
    addressAnchorUrl: fixture.server.baseUrl, accountSecret: owner.auth.accountSigningSeed });
  client = ui;
  await waitFor(() => ui.isAccountReady() && ui.isMachineActive(machine.target.machineId),
    { context: 'Workflow owner and enrolled OpenCode Machine are visible in the UI' });
  console.info('[workflow-reply-journey] Person and Machine visible');

  const act = async (actionId: ActionId, input: unknown) => {
    const result = await ui.executeConfirmed(actionId, input, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: ui.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID(),
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
        project: { machineId: machine.target.machineId, directory: workspace.path } },
    });
    if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
    return result.result;
  };
  const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
    runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
        permissionMode: 'read-only', terminal: { mode: 'plain' }, conversation: { kind: 'fresh' },
        modelSelection: { v: 2, updatedAt: Date.now(),
          ref: { source: 'native', agentTargetKey: 'agent:happier.agent.opencode/opencode', modelId } } },
      blocks: [{ kind: 'step', id: 'rate-limited', document: { text: prompt, references: [], attachments: [] },
        input: [], result: { kind: 'text' } }],
    } },
  }));
  console.info('[workflow-reply-journey] Start accepted');
  const observed = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
    runId, conditions: ['attention', 'terminal'], timeoutSeconds: 60,
  }));
  console.info('[workflow-reply-journey] Wait returned', observed.observation, observed.run.state);
  const history = WorkflowInvocationListResultV1Schema.parse(
    await act('workflow.run.invocations.list', { runId, includeContent: true }),
  );
  const failure = history.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'rate-limited');
  console.info('[workflow-reply-journey] Invocation', failure?.index.lifecycle,
    failure?.progress.execution?.kind, failure?.progress.reason?.code);
  expect(failure?.index.lifecycle).toBe('failed');
  const execution = failure?.progress.execution;
  if (execution?.kind !== 'session') throw new Error('Workflow history has no original Session input identity');
  const reply = SessionInputResultGetResultV1Schema.parse(await act(SESSION_INPUT_RESULT_GET_ACTION_ID_V1, {
    sessionId: execution.sessionId, localId: execution.localInputId, projection: 'reply',
  }));
  if (!reply.ok || !('projection' in reply) || reply.reply.status !== 'available') {
    throw new Error('The original Session Send has no persisted reply');
  }
  const runtimeIssue = { code: 'provider_endpoint_rate_limited',
    failureCause: { phase: 'turn', failureReason: 'rate_limit', httpStatus: 429 } };
  expect(reply.reply.progress.outcome).toMatchObject({ kind: 'failed', runtimeIssueV1: runtimeIssue });
  expect(reply.reply.progress.workflow).toMatchObject({ runId });
  expect(failure?.progress).toMatchObject({ replyOutcome: reply.reply.progress.outcome,
    reason: { code: 'provider_endpoint_rate_limited', runtimeIssueV1: runtimeIssue } });
  const nativePrompts = (await readFile(join(bin, 'native-opencode-rate-limit.log'), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line));
  expect(nativePrompts).toEqual([expect.objectContaining({ selectedModelId: modelId, input: expect.stringContaining(prompt) })]);
});
