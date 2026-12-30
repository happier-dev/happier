import { isExecutionRunActive } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { expect, it, vi } from 'vitest';

import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { listExecutionRunEntries, readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';

import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { startRun } from './host';
import { withPiEngine } from './pi';
import type { SimulatedVendor } from './types';

const prompt = (vendor: SimulatedVendor, count: number) =>
  vi.waitFor(() => expect(vendor.prompts).toHaveLength(count), { timeout: 15_000 });

async function reply(vendor: SimulatedVendor, text: string) {
  await vendor.say(text);
  await vendor.finishTurn();
}

it.each(['workflow', 'service'] as const)('keeps the answer when the %s ends after the idle Pi process exits', async owner => {
  await withPiEngine(async engine => {
    const run = await startRun(engine, 'First message', owner === 'workflow' ? { workflowRunId: 'resting-workflow' } : {});
    try {
      await prompt(engine.vendor, 1);
      await reply(engine.vendor, 'First answer.');
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      engine.vendor.exitStdout();
      await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', lifecycle: { state: 'recoverable' } }));
      const { runId } = run.readRun()!;
      if (owner === 'workflow') {
        await run.releaseCompletedWorkflowRuns('resting-workflow', 'fixture-account');
        expect(run.readRun()?.status).toBe('succeeded');
      }
      await run.dispose();
      expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
        status: owner === 'workflow' ? 'succeeded' : 'running', latestToolResult: 'First answer.',
      });
    } finally { await run.dispose(); }
  });
}, 40_000);

it('projects an exited kept Pi Run as idle in both Run state and the computer list', async () => {
  await withPiEngine(async engine => {
    const run = await startRun(engine, 'First message');
    try {
      await prompt(engine.vendor, 1);
      await reply(engine.vendor, 'First answer.');
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      engine.vendor.exitStdout();
      await vi.waitFor(() => expect(run.readRun()).toMatchObject({
        status: 'running', lifecycle: { state: 'recoverable' }, turnInFlight: false,
      }));
      expect(isExecutionRunActive(run.readRun()!)).toBe(false);
      const runId = run.readRun()!.runId;
      await vi.waitFor(async () => {
        const row = (await listExecutionRunEntries()).find(entry => entry.runId === runId);
        expect(row).toMatchObject({ status: 'running', turnInFlight: false });
        expect(isExecutionRunActive(row!)).toBe(false);
      });
    } finally { await run.dispose(); }
  });
}, 40_000);

it('continues a resting Pi conversation after its Run host disappears', async () => {
  await withPiEngine(async engine => {
    const run = await startRun(engine, 'First message');
    let replacement: Awaited<ReturnType<typeof run.recoverAfterHostLoss>> | undefined;
    const signalProcess = process.kill.bind(process);
    try {
      await prompt(engine.vendor, 1);
      await reply(engine.vendor, 'First answer.');
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      const { runId } = run.readRun()!;
      await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
        status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed' } },
        resumeHandle: { providerSessionId: engine.vendor.prompts[0]?.conversation },
      }));
      engine.vendor.exitStdout();
      await vi.waitFor(() => expect(run.readRun()?.lifecycle?.state).toBe('recoverable'));

      // Two real host instances share the checkpoint. Only the OS process observation is substituted.
      const probe = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (pid === process.pid && signal === 0) throw Object.assign(new Error('Process no longer exists'), { code: 'ESRCH' });
        return signalProcess(pid, signal);
      });
      try {
        const observingHost = await run.recoverAfterHostLoss();
        try {
          expect(observingHost.readRun()).toMatchObject({ status: 'running', turnInFlight: false,
            lifecycle: { state: 'recoverable' }, inputTurns: { last: { result: { value: 'First answer.' } } } });
        } finally { await observingHost.dispose(); }
        expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({ status: 'running', turnInFlight: false });
        replacement = await run.recoverAfterHostLoss();
        expect(await replacement.sendOrdinaryInput('Next message')).toMatchObject({ ok: true });
      } finally { probe.mockRestore(); }

      await prompt(engine.vendor, 2);
      expect(engine.vendor.prompts[1]).toMatchObject({ text: expect.stringContaining('Next message'),
        conversation: engine.vendor.prompts[0]?.conversation });
      await reply(engine.vendor, 'Next answer.');
      expect(await replacement.outcome()).toMatchObject({ status: 'completed' });
      expect(replacement.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'Next answer.' });
      expect(engine.vendor.prompts).toHaveLength(2);
    } finally {
      await replacement?.dispose();
      await run.dispose();
    }
  });
}, 40_000);

it('keeps an idle Claude Run with a live program open', async () => {
  await withClaudeEngine(async engine => {
    const run = await startRun(engine, 'First message');
    try {
      await prompt(engine.vendor, 1);
      await reply(engine.vendor, 'First answer.');
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }));
      expect(await run.sendAppRun('Next message')).toMatchObject({ ok: true });
      await prompt(engine.vendor, 2);
      await reply(engine.vendor, 'Next answer.');
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
    } finally { await run.dispose(); }
  });
}, 40_000);

it('reopens the same detached Pi Run after its stopped answer and program exit', async () => {
  await withPiEngine(async engine => {
    const run = await startRun(engine, 'First message');
    try {
      await prompt(engine.vendor, 1);
      await engine.vendor.say('Partial answer.');
      await run.stop();
      await vi.waitFor(() => expect(run.readRun()?.inputTurns?.last?.state).toBe('cancelled'));
      engine.vendor.exitStdout();
      await vi.waitFor(() => expect(run.readRun()).toMatchObject({
        status: 'running', turnInFlight: false, lifecycle: { state: 'recoverable' },
      }));
      expect(await run.sendAppRun('Next message')).toMatchObject({ ok: true });
      await prompt(engine.vendor, 2);
      expect(engine.vendor.prompts[1]?.conversation).toBe(engine.vendor.prompts[0]?.conversation);
      await reply(engine.vendor, 'Next answer.');
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
    } finally { await run.dispose(); }
  });
}, 40_000);

it('fails a Pi Run that loses its program during an answer', async () => {
  await withPiEngine(async engine => {
    const partial = 'Partial answer.';
    const received = vi.fn();
    const run = await startRun(engine, 'First message', { observeMessage: received });
    try {
      await prompt(engine.vendor, 1);
      await engine.vendor.say(partial);
      await vi.waitFor(() => expect(received).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'model-output', textDelta: partial }),
      ));
      engine.vendor.exitStdout();
      await vi.waitFor(() => expect(run.readRun()).toMatchObject({
        status: 'failed',
        inputTurns: { last: { state: 'failed', result: { kind: 'text', value: partial } } },
      }), { timeout: 15_000 });
    } finally { await run.dispose(); }
  });
}, 40_000);

it('reopens a kept Codex Run when its program exits after a refused read-only tool settles the turn', async () => {
  await withCodexEngine(async engine => {
    const run = await startRun(engine, 'First message', { permissionMode: 'read_only' });
    try {
      await prompt(engine.vendor, 1);
      expect(await engine.vendor.askForTool({ name: 'Bash', input: { command: 'touch refused.txt' } })).toBe('refused');
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining('read-only') });
      const resting = { status: 'running', turnInFlight: false,
        inputTurns: { last: { state: 'failed', error: { code: 'execution_run_tool_refused' } } } };
      await vi.waitFor(() => expect(run.readRun()).toMatchObject(resting));

      engine.vendor.endConnection();
      await vi.waitFor(() => expect(run.readRun()).toMatchObject({ ...resting, lifecycle: { state: 'recoverable' } }));
      expect(await run.sendAppRun('Next message')).toMatchObject({ ok: true });
      await prompt(engine.vendor, 2);
      expect(engine.vendor.prompts[1]).toMatchObject({ text: expect.stringContaining('Next message'),
        conversation: engine.vendor.prompts[0]?.conversation });
      await reply(engine.vendor, 'Next answer.');
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      expect(run.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'Next answer.' });
    } finally { await run.dispose(); }
  });
}, 40_000);

it('reopens a stopped Codex Run from its Session queue and answers both queued messages in order', async () => {
  await withCodexEngine(async engine => {
    await withAdmittedSessionRun({
      parentRuntime: true, directOwner: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
      async run({ bridge, credentials, nativeOpen, requesterWorkAttributionV1, serverHttpBaseUrl, session, start }) {
        if (!bridge) throw new Error('Expected the direct Run host');
        nativeOpen.mockImplementation((request, context) => engine.runtime.sessions.open({
          ...request, cwd: engine.cwd,
          launchEnvironment: { ...request.launchEnvironment, values: { ...engine.env } },
        }, { ...context, services: { ...context.services, ...engine.services } }));
        const unsubscribe = session.subscribeExecutionRunPendingTarget(id => bridge.reconcilePendingExecutionRunTarget(id));
        const { runId } = await start({ instructions: '', runClass: 'long_lived', retentionPolicy: 'resumable' });
        const url = `${serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`;
        const headers = { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' };
        const enqueue = async (text: string) => {
          const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({
            v: 1, localId: text, targetMachineId: requesterWorkAttributionV1.machineId,
            requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
              meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } },
          }) });
          expect(response.status, await response.text()).toBe(200);
        };
        try {
          await enqueue('First message');
          await prompt(engine.vendor, 1);
          await engine.vendor.say('Partial answer.');
          const turns = await vi.waitFor(() => {
            const inputTurns = bridge.getPublic(runId)?.inputTurns;
            expect(inputTurns?.current?.turnId).toBeDefined();
            return inputTurns!;
          });
          expect(await bridge.cancelCurrentTurn(runId, {
            occurrenceId: turns.occurrenceId, turnId: turns.current!.turnId,
          })).toMatchObject({ ok: true });
          await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.last?.state).toBe('cancelled'));
          engine.vendor.endConnection();
          await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({
            status: 'running', turnInFlight: false, lifecycle: { state: 'recoverable' },
          }));

          await enqueue('Second message');
          await prompt(engine.vendor, 2);
          expect(engine.vendor.prompts[1]?.text).toContain('Second message');
          expect(engine.vendor.prompts[1]?.conversation).toBe(engine.vendor.prompts[0]?.conversation);
          await enqueue('Third message');
          expect(engine.vendor.prompts).toHaveLength(2);
          await reply(engine.vendor, 'Second answer.');
          await prompt(engine.vendor, 3);
          expect(engine.vendor.prompts[2]?.text).toContain('Third message');
          await reply(engine.vendor, 'Third answer.');
          await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.last).toMatchObject({
            state: 'completed', inputIds: ['Third message'],
          }));
        } finally {
          unsubscribe();
          await bridge.stop(runId);
        }
      },
    });
  });
}, 60_000);
