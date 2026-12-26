import { describe, expect, it, vi } from 'vitest';

import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { PluginProtocolClientSpec } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import {
  ExecutionRunCancelTurnResponseSchema,
  ExecutionRunGetResponseSchema,
  resolveExecutionRunInteractionAffordances,
} from '@happier-dev/protocol';
import { withGeminiEngine } from './acp';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession, startRun, type EngineConversation } from './host';
import { withMuseEngine } from './muse';
import { withPiEngine } from './pi';
import { spawnEngineJsonStreamPeer } from './stdioPeer';
import type { SimulatedEngine } from './types';

type WithStdout = (run: (engine: SimulatedEngine & { vendor: { emitStdout(line: string): void } }) => Promise<void>) => Promise<void>;
type WithStdoutExit = (run: (engine: SimulatedEngine & { vendor: {
  emitStdout(line: string): void;
  exitStdout(): void;
} }) => Promise<void>) => Promise<void>;

const pi: WithStdoutExit = run => withPiEngine(run, true);
const codexTestFrameBytes = 512 * 1024;
const codex: WithStdout = run => withCodexEngine(run, undefined, codexTestFrameBytes);
const claude: WithStdoutExit = run => withClaudeEngine(async engine => {
  const exec = engine.services.exec as ExecService;
  let live: Awaited<ReturnType<typeof spawnEngineJsonStreamPeer>> | undefined;
  async function spawn(spec: PluginProtocolClientSpec, options?: Parameters<ExecService['clients']['spawn']>[1]) {
    if (spec.kind !== 'jsonStream') throw new Error('Expected Claude stream JSON launch');
    const vendor = await exec.clients.spawn(spec, options);
    try {
      const peer = await spawnEngineJsonStreamPeer(engine.cwd, spec, record => vendor.client.write(record));
      live = peer;
      const feed = vendor.client.subscribe(record => peer.emitLine(JSON.stringify(record)));
      void peer.handle.wait().then(async () => {
        feed.dispose();
        await vendor.dispose();
        if (live === peer) live = undefined;
      }).catch(() => undefined);
      return peer.handle;
    } catch (error) {
      await vendor.dispose();
      throw error;
    }
  }
  await run({ ...engine, services: { ...engine.services, exec: { ...exec, clients: { ...exec.clients, spawn } } },
    vendor: { ...engine.vendor,
      emitStdout(line) {
        if (!live) throw new Error('Claude has no live stdio process');
        live.emitLine(line);
      },
      exitStdout() {
        if (!live) throw new Error('Claude has no live stdio process');
        live.finish();
      },
    } });
});

describe.each([
  { engine: 'Pi', start: pi, oversized: largePiRecord },
  { engine: 'Claude', start: claude, oversized: largeClaudeRecord },
])('$engine Run controls after child exit', ({ start, oversized }) => {
  it.each(['fatal stdout', 'clean exit'] as const)('reports the expected Stop response refusal and still stops the Run after %s', exit =>
    start(async engine => {
      const { vendor } = engine;
      const run = await startRun(engine, 'Establish a provider session');
      try {
        const send = async (message: string, resume?: true) => {
          const result = await run.sendAppRun(message, resume);
          expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        };
        const readActive = (message: string) => vi.waitFor(async () => {
          expect(vendor.prompts.filter(prompt => prompt.text.includes(message))).toHaveLength(1);
          const result = await run.readAppRun();
          expect(result).toHaveProperty('run');
          const { run: current } = ExecutionRunGetResponseSchema.parse(result);
          expect(current.status).toBe('running');
          expect(resolveExecutionRunInteractionAffordances(current).canCancelTurn).toBe(true);
          expect(current.inputTurns?.current?.state).toBe('active');
          return { runId: current.runId, occurrenceId: current.inputTurns!.occurrenceId,
            turnId: current.inputTurns!.current!.turnId };
        });
        await readActive('Establish a provider session');
        await vendor.say('Ready');
        await vendor.finishTurn();
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
        await send('Stop before exit');
        const initial = await readActive('Stop before exit');
        expect(await run.stopAppResponse(initial)).toMatchObject({ ok: true, status: 'requested' });
        expect(await run.outcome()).toMatchObject({ status: 'cancelled' });
        await send('Answer before exit');
        const before = await readActive('Answer before exit');
        await vendor.say('Answer is in progress');
        if (exit === 'fatal stdout') vendor.emitStdout(oversized());
        else vendor.exitStdout();
        expect(await run.outcome()).toMatchObject({ status: 'failed' });

        await send('Reopen message', true);
        const resumed = await readActive('Reopen message');
        expect(resumed.runId).toBe(before.runId);
        expect(resumed.occurrenceId).not.toBe(before.occurrenceId);
        await vendor.say('Reopened answer');
        await vendor.finishTurn();
        expect(await run.outcome()).toMatchObject({ status: 'completed' });

        await send('Stop this later answer');
        const later = await readActive('Stop this later answer');
        expect(later.runId).toBe(resumed.runId);
        expect(later.occurrenceId).toBe(resumed.occurrenceId);
        expect(later.turnId).not.toBe(resumed.turnId);
        const response = ExecutionRunCancelTurnResponseSchema.parse(await run.stopAppResponse(later));
        expect(await run.stopAppRun()).toMatchObject({ ok: true, status: 'cancelled' });
        // Expected failure until message-triggered resume registers its new controller occurrence.
        expect(response).toMatchObject({ ok: false, errorCode: 'execution_run_not_current' });
      } finally {
        await run.dispose();
      }
    }));
});
const nonJson = 'fetching…';
// The Pi audit probe writes a large JSON event while the answer is streaming.
function largePiRecord() {
  return JSON.stringify({ type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'x'.repeat(16 * 1024 * 1024) } });
}
function largeClaudeRecord() {
  return JSON.stringify({ type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(32 * 1024 * 1024) }] } });
}
const largeCodexRecord = () => JSON.stringify({ method: 'item/agentMessage/delta', params: { delta: 'x'.repeat(codexTestFrameBytes) } });

describe.each([['Session', openSession], ['Run', startRun]] as const)('%s engine stdout during an active answer', (surface, open) => {
  it.each([
    { engine: 'Pi', start: pi, fault: 'non-JSON' },
    { engine: 'Claude', start: claude, fault: 'non-JSON' },
    { engine: 'Codex', start: codex, fault: 'non-JSON' },
    { engine: 'Muse', start: withMuseEngine, fault: 'non-JSON' },
    { engine: 'ACP (Gemini)', start: withGeminiEngine, fault: 'non-JSON' },
    { engine: 'Pi', start: pi, fault: 'oversized', oversized: largePiRecord },
    { engine: 'Claude', start: claude, fault: 'oversized', oversized: largeClaudeRecord },
    { engine: 'Codex', start: codex, fault: 'oversized', oversized: largeCodexRecord },
  ])('$engine settles a turn after $fault stdout', async ({ engine: name, start, oversized }) => {
    await start(async engine => {
      const { vendor } = engine;
      let conversation: EngineConversation = await open(engine, 'Warm up');
      const countPrompts = (text: string) => vendor.prompts.filter(prompt => prompt.text.includes(text)).length;
      const interrupt = async () => {
        await conversation.send('Interrupt this message');
        await vi.waitFor(() => {
          expect(countPrompts('Interrupt this message')).toBe(1);
          expect(conversation.working).toBe(true);
        });
        await conversation.stop();
        expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
      };
      try {
        await vi.waitFor(() => expect(countPrompts('Warm up')).toBe(1));
        await vendor.say('Ready', { input: 1, output: 1 });
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        // Stop a live answer before taking down the process in the oversized case.
        if (oversized) await interrupt();
        await conversation.send('Answer this message');
        await vi.waitFor(() => {
          expect(countPrompts('Answer this message')).toBe(1);
          expect(conversation.working).toBe(true);
        });
        await vendor.say('Answer is in progress');
        vendor.emitStdout(oversized?.() ?? nonJson);
        if (oversized) {
          const outcome = await conversation.outcome();
          expect(outcome).toMatchObject({ status: 'failed' });
          expect(outcome.reason).toMatch(/\S/u);
        } else {
          await vendor.say('Answer continued after the log');
          await vendor.finishTurn();
          expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
          expect(conversation.shown()).toContain('Answer continued after the log');
        }

        if (oversized && surface === 'Session' && (name === 'Pi' || name === 'Codex')) {
          // This fixture opens one runtime per Session runner. Start another runner
          // for the persisted Session once those backends end the runtime.
          conversation = await conversation.reopen('Next message');
        } else {
          await conversation.send('Next message');
        }
        await vi.waitFor(() => expect(countPrompts('Next message')).toBe(1));
        await vendor.say('Next reply');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        expect(conversation.shown()).toContain('Next reply');
        expect(countPrompts('Next message')).toBe(1);
        if (!oversized) await interrupt();
      } finally {
        await conversation.dispose();
      }
    });
  });
});
