import { describe, expect, it, vi } from 'vitest';

import type { AgentMessage } from '@/agent/core/AgentMessage';

import { withGrokEngine, withKiroEngine } from './acp';
import { openSession, startRun } from './host';

const parentText = 'The parent answer';
const message = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

function foreground(events: readonly AgentMessage[]): string {
  return events.flatMap(event => event.type === 'model-output' ? [event.textDelta ?? event.fullText ?? ''] : []).join('');
}

function expectChild(shown: string, events: AgentMessage[], surface: 'Session' | 'Run', text: string, providerId: string): string {
  if (surface === 'Run') {
    const launch = events.find(event => event.type === 'tool-call' && event.callId === providerId);
    expect(launch).toMatchObject({ type: 'tool-call', toolName: 'SubAgent', args: { sidechainId: expect.any(String) } });
    const chunk = events.find(event => event.type === 'native-subagent-chunk' && event.text === text);
    expect(chunk).toMatchObject({ launchToolCallId: (launch as { args: { sidechainId: string } }).args.sidechainId });
    if (chunk?.type !== 'native-subagent-chunk') throw new Error('Child text was not emitted');
    return chunk.launchToolCallId;
  }
  const rows = JSON.parse(shown).filter(Array.isArray).map((row: unknown[]) => row[1]).filter(Boolean);
  const child = rows.find((row: { message?: string }) => row.message === text);
  expect(child).toMatchObject({ type: 'message', sidechainId: expect.any(String) });
  expect(rows).toContainEqual(expect.objectContaining({ type: 'tool-call', name: 'SubAgent',
    input: expect.objectContaining({ sidechainId: child.sidechainId }) }));
  expect(rows).toContainEqual(expect.objectContaining({ type: 'message', message: parentText }));
  expect(rows.find((row: { message?: string }) => row.message === parentText)?.sidechainId).toBeFalsy();
  return child.sidechainId;
}

describe.each(['Session', 'Run'] as const)('ACP children in a %s', surface => {
  it('keeps Grok child text on its sidechain and answers a registered child permission', async () => {
    await withGrokEngine(async engine => {
      const { vendor } = engine;
      const events: AgentMessage[] = [];
      const conversation = surface === 'Session' ? await openSession(engine, 'First message')
        : await startRun(engine, 'First message', { observeMessage: event => { events.push(event); } });
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        const acp = vendor.acp!;
        // Recorded with the real program: the lifecycle is on a vendor notification,
        // while standard ACP text is sent under child_session_id.
        const child = 'subagent-1';
        const childText = "I'll list the current folder and reply with the file names only.";
        const request = { sessionId: child,
          toolCall: { toolCallId: 'child-tool', title: 'Run printf', kind: 'execute', rawInput: { command: 'printf child' } },
          options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] };
        // The audit's F26 uses standard ACP permission on the child's ID.
        expect(await acp.requestPermission(request)).toBe('refused');
        expect(conversation.asked).toBe(0);
        const foreignText = 'Unrelated conversation';
        acp.notify('session/update', message(foreignText), child);
        acp.notify('_x.ai/session_notification', { sessionUpdate: 'subagent_spawned', subagent_id: child,
          child_session_id: child, parent_session_id: vendor.prompts[0]!.conversation,
          subagent_type: 'general-purpose', description: 'List folder files' });
        acp.notify('session/update', message(childText), child);
        await vendor.say(parentText);
        await vi.waitFor(() => expect(surface === 'Session' ? conversation.shown() : foreground(events)).toContain(parentText), { timeout: 5_000 });
        const permission = acp.requestPermission(request);
        await expect(Promise.race([permission, conversation.answer('approved').then(() => permission)])).resolves.toBe('allowed');
        acp.notify('_x.ai/session_notification', { sessionUpdate: 'subagent_finished', subagent_id: child,
          child_session_id: child, status: 'completed' });
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        const shown = conversation.shown();
        expectChild(shown, events, surface, childText, child);
        expect(shown).not.toContain(foreignText);
        expect(foreground(events)).not.toContain(foreignText);
        expect(foreground(events)).not.toContain(childText);
      } finally {
        await conversation.dispose();
      }
    });
  });

  it('keeps two Kiro children distinct when their chunks carry the parent conversation ID', async () => {
    await withKiroEngine(async engine => {
      const { vendor } = engine;
      const events: AgentMessage[] = [];
      const conversation = surface === 'Session' ? await openSession(engine, 'First message')
        : await startRun(engine, 'First message', { observeMessage: event => { events.push(event); } });
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        const acp = vendor.acp!;
        // Recorded with the real program. Each subtask ID differs from its tool call ID.
        const first = { id: 'invoke_subagent_tooluse_2NMymmwiK17KB0YUNtZgLP',
          alias: '00000000-0000-4000-9000-000000000004', text: "'ll read the package.json file from" };
        const second = { id: 'invoke_subagent_tooluse_1DMwxJSARi2dusfsSZGm1O',
          alias: '00000000-0000-4000-9000-000000000005', text: "I'll read the tsconfig.json" };
        for (const child of [first, second]) {
          acp.notify('session/update', { sessionUpdate: 'tool_call', toolCallId: child.id,
            title: 'Sub-agent: general-task-execution', kind: 'other', status: 'pending',
            rawInput: { name: 'general-task-execution' },
            _meta: { kiro: { kind: 'agent-subtask', agentSubtaskId: child.alias } } });
        }
        for (const child of [first, second]) {
          acp.notify('session/update', { ...message(child.text),
            _meta: { kiro: { agentSubtaskId: child.alias } } });
        }
        await vendor.say(parentText);
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        const shown = conversation.shown();
        expect(shown).toContain(parentText);
        expect(foreground(events)).not.toContain(first.text);
        expect(foreground(events)).not.toContain(second.text);
        // A child's text is stored on its own, not by the end of the parent's turn.
        await vi.waitFor(() => {
          const stored = conversation.shown();
          const firstSidechain = expectChild(stored, events, surface, first.text, first.id);
          const secondSidechain = expectChild(stored, events, surface, second.text, second.id);
          expect(firstSidechain).not.toBe(secondSidechain);
        }, { timeout: 5_000 });
      } finally {
        await conversation.dispose();
      }
    });
  });
});
