import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { expect, it, vi } from 'vitest';

import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { readSupervisedPluginProcessIdForHost } from '@/plugins/runtime/exec/processSupervisor';
import type { ExecutionRunHostRuntimeMessageHandler } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';

import { withCodexEngine } from './codex';
import { withClaudeEngine } from './claude';
import { withOpenCodeEngine } from './opencode';
import { startRun } from './host';

const partial = 'Half an answer.';
const surfaces = [
  { surface: 'bounded Run', options: { bounded: true as const }, workflow: false },
  { surface: 'kept Run', options: {}, workflow: false },
  { surface: 'Workflow step', options: { workflowRunId: 'half-answer-workflow' }, workflow: true },
] as const;

async function expectFailedAnswer(run: Awaited<ReturnType<typeof startRun>>, code: string, workflow: boolean) {
  await run.waitForRunTerminal();
  const publicRun = run.readRun()!;
  expect(publicRun).toMatchObject({ status: 'failed', error: { code },
    inputTurns: { last: { state: 'failed', result: { kind: 'text', value: partial }, error: { code } } } });
  if (workflow) {
    const observation = await observeWorkflowDetachedExecutionRunInput({
      runId: publicRun.runId, localInputId: publicRun.inputTurns!.last!.inputIds[0]!, get: run.readRunResponse,
    });
    expect(observation).toMatchObject({ kind: 'failed', code });
    expect(observation).not.toHaveProperty('result');
  }
}

it.each(surfaces.flatMap(surface => (['socket closes', 'child is killed'] as const).map(failure => ({ ...surface, failure }))))(
  'keeps the partial answer and turn failure in a $surface when the Codex $failure', ({ options, workflow, failure }) => withCodexEngine(async engine => {
  let childPid: number | undefined;
  const nativeExec = engine.services.exec as ExecService;
  const exec: ExecService = { ...nativeExec, clients: { ...nativeExec.clients, async spawn(request, options) {
    const handle = await nativeExec.clients.spawn(request, options);
    childPid = readSupervisedPluginProcessIdForHost(handle.process) ?? undefined;
    return handle;
  } } };
  const received = vi.fn<ExecutionRunHostRuntimeMessageHandler>();
  const run = await startRun({ ...engine, services: { ...engine.services, exec } }, 'Start an answer', {
    ...options, observeMessage: received,
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say(partial);
    await vi.waitFor(() => expect(JSON.stringify(received.mock.calls)).toContain(partial), { timeout: 15_000 });
    if (failure === 'socket closes') engine.vendor.endConnection();
    else {
      if (childPid === undefined) throw new Error('Missing the stdio fixture child');
      process.kill(childPid, 'SIGKILL');
    }
    await expectFailedAnswer(run, 'codex_app_server_unexpected_exit', workflow);
  } finally {
    await run.dispose();
  }
}, undefined, failure === 'child is killed' ? 1024 * 1024 : undefined), 40_000);

it.each(surfaces)('keeps the partial answer and turn failure in a $surface when the Claude process exits',
  ({ options, workflow }) => withClaudeEngine(async engine => {
    const received = vi.fn<ExecutionRunHostRuntimeMessageHandler>();
    const run = await startRun(engine, 'Start an answer', { ...options, observeMessage: received });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.say(partial);
      await vi.waitFor(() => expect(JSON.stringify(received.mock.calls)).toContain(partial), { timeout: 15_000 });
      await engine.vendor.exitDuringAnswer();
      await expectFailedAnswer(run, 'claude_sdk_no_result', workflow);
    } finally {
      await run.dispose();
    }
  }), 40_000);

it.each(surfaces.flatMap(surface => (['connection first', 'process first'] as const).map(order => ({ ...surface, order }))))(
  'keeps the partial answer and turn failure in a $surface when OpenCode exits ($order)',
  ({ options, workflow, order }) => withOpenCodeEngine(async engine => {
    const received = vi.fn<ExecutionRunHostRuntimeMessageHandler>();
    const run = await startRun(engine, 'Start an answer', { ...options, observeMessage: received });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.say(partial);
      await vi.waitFor(() => expect(JSON.stringify(received.mock.calls)).toContain(partial), { timeout: 15_000 });
      await engine.vendor.exitDuringAnswer(order);
      await expectFailedAnswer(run, 'opencode_managed_server_unhealthy', workflow);
    } finally {
      await run.dispose();
    }
  }, 'managed', { executable: 'opencode', shape: 'v1' }), 40_000);
