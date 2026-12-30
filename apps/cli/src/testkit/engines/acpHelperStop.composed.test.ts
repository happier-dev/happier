import { expect, it, vi } from 'vitest';

import { withCopilotEngine, withOhMyPiEngine } from './acp';
import { openSession } from './host';

type Session = Awaited<ReturnType<typeof openSession>>;
type ToolRow = Readonly<{
  type: 'tool-call' | 'tool-result';
  callId: string;
  name?: string;
  input?: { label?: string };
  output?: unknown;
}>;

function toolRows(session: Session): readonly ToolRow[] {
  return JSON.parse(session.shown()).flatMap((row: unknown) =>
    Array.isArray(row) && (row[1]?.type === 'tool-call' || row[1]?.type === 'tool-result') ? [row[1]] : []);
}

const uncertainStop = { status: 'unknown', code: 'native_helper_stop_unconfirmed' };

it.each([false, true])('shows whether Copilot confirmed its helper result at Stop (confirmed=%s)', confirmed =>
  withCopilotEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Ask a helper to look it up');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const acp = vendor.acp!;
      const toolCallId = 'delegate';
      acp.notify('session/update', {
        sessionUpdate: 'tool_call', toolCallId, title: 'Look it up', kind: 'other', status: 'pending',
        rawInput: { description: 'Look it up', prompt: 'Say the word', name: 'look', agent_type: 'general-purpose', mode: 'sync' },
      });
      acp.notify('session/update', { sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });
      await vi.waitFor(() => expect(toolRows(session)).toContainEqual(
        expect.objectContaining({ type: 'tool-call', callId: toolCallId, name: 'SubAgent' }),
      ));
      const result = () => toolRows(session).find(row => row.type === 'tool-result' && row.callId === toolCallId)?.output;
      const nativeResult = { content: 'I looked it up.' };
      if (confirmed) {
        acp.notify('session/update', { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput: nativeResult });
        await vi.waitFor(() => expect(result()).toEqual(expect.objectContaining(nativeResult)));
      }

      await session.stop();
      expect(await session.outcome()).toMatchObject({ status: 'cancelled' });
      expect(result()).toEqual(expect.objectContaining(confirmed ? nativeResult : uncertainStop));
      if (confirmed) expect(result()).not.toEqual(expect.objectContaining(uncertainStop));
    } finally { await session.dispose(); }
  }));

it('shows uncertainty for the Oh My Pi helper until the program confirms its result', () =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Ask a helper to look it up');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const acp = vendor.acp!;
      const toolCallId = 'task-launch';
      acp.notify('session/update', {
        sessionUpdate: 'tool_call', toolCallId, name: 'task', title: 'task', kind: 'other', status: 'pending',
        rawInput: { tasks: [{ id: 'look', description: 'Look it up', prompt: 'Say the word' }] },
      });
      const reply = (status: 'running' | 'completed') => acp.notify('session/update', {
        sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
        rawOutput: { content: [{ type: 'text', text: 'Spawned agent look.' }], details: {
          progress: [{ id: 'look', status }],
          results: status === 'completed' ? [{ id: 'look', exitCode: 0, output: 'I looked it up.' }] : [],
        } },
      });
      reply('running');
      const helper = await vi.waitFor(() => {
        const row = toolRows(session).find(row => row.type === 'tool-call' && row.name === 'SubAgent' && row.input?.label === 'look');
        expect(row).toBeDefined();
        return row!;
      });
      const helperResult = () => toolRows(session).filter(row => row.type === 'tool-result' && row.callId === helper.callId).at(-1)?.output;

      await session.stop();
      expect(await session.outcome()).toMatchObject({ status: 'cancelled' });
      expect(helperResult()).toEqual(expect.objectContaining(uncertainStop));
      expect(toolRows(session).find(row => row.type === 'tool-result' && row.callId === toolCallId)?.output)
        .not.toEqual(expect.objectContaining(uncertainStop));

      await session.send('Continue');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      reply('completed');
      await vi.waitFor(() => expect(helperResult()).toEqual(expect.objectContaining({ status: 'completed' })));
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally { await session.dispose(); }
  }));
