import { expect, it, vi } from 'vitest';

import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';

import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { startRun } from './host';
import { withMuseEngine } from './muse';

const vendors = [
  { name: 'Claude', withEngine: withClaudeEngine, tool: 'Bash', mode: 'ask-first' },
  { name: 'Codex', withEngine: withCodexEngine, tool: 'Bash', mode: undefined },
  { name: 'Muse', withEngine: withMuseEngine, tool: 'bash', mode: undefined },
] as const;
const workflowOptions = { workflowRunId: 'refused-approval-workflow', withoutApprovalTarget: true } as const;
const code = 'execution_run_interaction_unavailable';

it.each(vendors)('$name fails a bounded Run when nobody can approve its tool', ({ withEngine, tool, mode }) => withEngine(async engine => {
  const run = await startRun({ ...engine, acpSessionModeId: mode }, 'Make the change', { ...workflowOptions, bounded: true });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const execute = vi.fn();
    const approval = engine.vendor.askForTool({ name: tool, input: { command: 'touch draft.txt' } }, execute);
    void approval.catch(() => undefined);
    expect(await run.waitForAppRun()).toMatchObject({
      ok: true, status: 'failed', result: { run: { error: { code, refusedTool: { name: tool } } } },
    });
    const response = ExecutionRunGetResponseSchema.parse(await run.readAppRun());
    expect(response.run).toMatchObject({ status: 'failed', error: { code, refusedTool: { name: tool } } });
    expect(response.run.inputTurns?.last).toMatchObject({ state: 'failed', error: { code, refusedTool: { name: tool } } });
    expect(response.run.inputTurns?.last?.result).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  } finally { await run.dispose(); }
}));

it.each(vendors.flatMap(vendor => [false, true].map(answered => ({ ...vendor, answered }))))(
  '$name exposes the refused tool in its kept Run and Workflow result with answered=$answered', ({ withEngine, tool, mode, answered }) => withEngine(async engine => {
    const run = await startRun({ ...engine, acpSessionModeId: mode }, 'Make the change if possible', workflowOptions);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      expect(await engine.vendor.askForTool({ name: tool, input: { command: 'touch draft.txt' } })).toBe('refused');
      const answer = 'I checked the draft without changing it.';
      if (answered) await engine.vendor.say(answer);
      await engine.vendor.finishTurn();
      const localInputId = 'input-1';
      const { run: settled } = ExecutionRunGetResponseSchema.parse(await run.readAppRun(localInputId));
      expect(settled.inputTurns?.last).toMatchObject({
        state: answered ? 'completed' : 'failed', error: { refusedTool: { name: tool, reasonCode: code } },
      });
      const observation = await observeWorkflowDetachedExecutionRunInput({
        runId: settled.runId, localInputId, get: () => run.readAppRun(),
      });
      if (answered) {
        expect(observation).toMatchObject({ kind: 'completed', result: answer,
          refusalNotice: { refusedTool: { name: tool }, message: expect.stringContaining(tool) } });
      } else {
        expect(observation).toMatchObject({ kind: 'failed', message: expect.stringContaining(tool) });
        expect(observation).not.toHaveProperty('result');
      }
    } finally { await run.dispose(); }
  }),
);
