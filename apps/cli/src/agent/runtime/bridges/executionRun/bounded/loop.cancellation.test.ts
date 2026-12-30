import { describe, expect, it, vi } from 'vitest';

import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { withClaudeEngine } from '@/testkit/engines/claude';
import { withCodexEngine } from '@/testkit/engines/codex';
import { startRun } from '@/testkit/engines/host';

describe('Cancel response in a one-time Run', () => {
  it('cancels the Codex Run and the detached Workflow input despite partial output', async () => {
    await withCodexEngine(async engine => {
      const run = await startRun(engine, 'Work on the Workflow step', { bounded: true, workflowRunId: 'workflow-stop' });
      try {
        await vi.waitFor(() => {
          expect(engine.vendor.prompts).toHaveLength(1);
          expect(run.readRun()?.inputTurns?.current?.state).toBe('active');
        });
        await engine.vendor.say('Unfinished answer');
        const runId = run.readRun()!.runId;
        await run.stop();
        await run.waitForRunTerminal();

        await expect(observeWorkflowDetachedExecutionRunInput({
          runId,
          localInputId: 'input-1',
          get: run.readRunResponse,
        })).resolves.toMatchObject({ kind: 'cancelled', code: 'execution_run_input_cancelled' });
        expect(run.readRun()).toMatchObject({ status: 'cancelled', inputTurns: { last: { state: 'cancelled' } } });
        expect(run.readRun()?.error).toBeUndefined();
      } finally {
        await run.dispose();
      }
    });
  });

  it('cancels the Claude Run after the person stops it', async () => {
    await withClaudeEngine(async engine => {
      const run = await startRun(engine, 'Work until stopped', { bounded: true });
      try {
        await vi.waitFor(() => {
          expect(engine.vendor.prompts).toHaveLength(1);
          expect(run.readRun()?.inputTurns?.current?.state).toBe('active');
        });
        await run.stop();
        await run.waitForRunTerminal();

        expect(run.readRun()).toMatchObject({ status: 'cancelled', inputTurns: { last: { state: 'cancelled' } } });
        expect(run.readRun()?.error).toBeUndefined();
      } finally {
        await run.dispose();
      }
    });
  });

  it('keeps a provider-originated interruption as the reason the Codex Run ended', async () => {
    await withCodexEngine(async engine => {
      const run = await startRun(engine, 'Work until interrupted by the provider', { bounded: true });
      try {
        await vi.waitFor(() => {
          expect(engine.vendor.prompts).toHaveLength(1);
          expect(run.readRun()?.inputTurns?.current?.state).toBe('active');
        });
        if (!engine.vendor.replay) throw new Error('Expected a Codex replay fixture');
        await engine.vendor.replay([{
          method: 'turn/completed',
          params: { threadId: '$conversation', turn: { id: '$turn', status: 'interrupted', error: null } },
        }]);
        await run.waitForRunTerminal();

        expect(run.readRun()).toMatchObject({
          status: 'failed',
          error: { message: expect.stringMatching(/cancelled|interrupted/i) },
          inputTurns: { last: { state: 'failed' } },
        });
      } finally {
        await run.dispose();
      }
    });
  });
});
