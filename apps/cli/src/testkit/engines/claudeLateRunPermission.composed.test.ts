import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '@happier-dev/protocol/common/records';
import { expect, it, vi } from 'vitest';

import { withClaudeEngine } from './claude';
import { startRun } from './host';

it.each(['approved', 'denied', 'abort', 'provider stop', 'read-only', 'unknown helper'] as const)(
  'settles a Claude helper write after the retained Run’s foreground answer as %s', decision => withClaudeEngine(async engine => {
    const { vendor, cwd } = engine;
    const run = await startRun(engine, 'MSGA ask a helper', {
      permissionMode: decision === 'read-only' ? 'read_only' : 'default',
    });
    const launchId = 'toolu_3ujxj6m6bk';
    const agentId = 'a7fbfab768cab14d9';
    const runId = '0mya6f11c-4670eb93';
    const description = 'Look it up';
    const prompt = 'CHILDTASK say the word';
    const marker = join(cwd, 'child.txt');
    const launch = { task_id: agentId, run_id: runId, task_type: 'local_agent', subagent_type: 'general-purpose', description };
    const taskResult = { isAsync: true, status: 'async_launched', agentId, description, prompt };
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const occurrenceId = run.readRun()?.inputTurns?.occurrenceId;
      expect(occurrenceId).toBeTruthy();
      // Claude Code 2.1.358 N2 detached Run. Both the task start and the async result name the helper launched by MSGA.
      await vendor.replay!([
        { type: 'assistant', parent_tool_use_id: null, uuid: '$id', session_id: '$conversation', message: {
          id: 'msg_go1mzftcwu', role: 'assistant', type: 'message', model: engine.model, content: [{ type: 'tool_use', id: launchId, name: 'Agent',
            input: { description, prompt, subagent_type: 'general-purpose', run_in_background: true } }],
        } },
        { type: 'system', subtype: 'background_tasks_changed', tasks: [launch], uuid: '$id', session_id: '$conversation' },
        { type: 'system', subtype: 'task_started', ...launch, tool_use_id: launchId, is_backgrounded: true,
          spawn_depth: 1, prompt, uuid: '$id', session_id: '$conversation' },
        { type: 'user', parent_tool_use_id: null, uuid: '$id', session_id: '$conversation', message: { role: 'user',
          content: [{ type: 'tool_result', tool_use_id: launchId,
            content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${agentId}` }] }],
        }, tool_use_result: taskResult },
        { type: 'assistant', parent_tool_use_id: null, uuid: '$id', session_id: '$conversation', message: {
          id: 'msg_fgbgkzfzgr', role: 'assistant', type: 'message', model: engine.model,
          content: [{ type: 'text', text: 'SAYMSGAANSWER.' }],
        } },
        { type: 'result', subtype: 'success', is_error: false, uuid: '$id', session_id: '$conversation',
          stop_reason: 'end_turn', terminal_reason: 'completed', result: 'SAYMSGAANSWER.', num_turns: 2,
          user_message_uuid: '$prompt', user_message_uuids: ['$prompt'], queued_turn_count: 0 },
        { type: 'command_lifecycle', command_uuid: '$prompt', state: 'completed', uuid: '$id', session_id: '$conversation' },
      ]);
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      expect(run.readRun()).toMatchObject({ status: 'running', inputTurns: { occurrenceId, last: {
        state: 'completed', result: { kind: 'text', value: 'SAYMSGAANSWER.' },
      } } });
      await vi.waitFor(() => expect(run.working).toBe(false));
      expect(run.asked).toBe(0);

      const process = vendor.processes[0]!;
      const sessionId = vendor.prompts[0]!.conversation;
      const emit = (frame: object) => process.emit({ session_id: sessionId, uuid: randomUUID(), ...frame });
      const requestAgentId = decision === 'unknown helper' ? 'a226dae3abc99a741' : agentId;
      const commandId = 'toolu_vgsz4zx0sl';
      const requestId = randomUUID();
      const input = { command: 'echo child > child.txt', description: 'Write a file' };
      await emit({ type: 'assistant', parent_tool_use_id: launchId, agent_id: agentId, message: {
        id: 'msg_6pjaa3m9vt', role: 'assistant', type: 'message', content: [{ type: 'tool_use', id: commandId, name: 'Bash', input }],
      } });
      await emit({ type: 'system', subtype: 'task_progress', ...launch, tool_use_id: launchId, last_tool_name: 'Bash' });
      await emit({ type: 'control_request', request_id: requestId, request: {
        subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash', tool_use_id: commandId,
        agent_id: requestAgentId, input, description: input.description, blocked_path: marker,
        permission_suggestions: [
          { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo child *' }], behavior: 'allow', destination: 'localSettings' },
          { type: 'addDirectories', directories: [cwd], destination: 'session' },
        ],
      } });
      const readReply = () => {
        for (const row of process.written) {
          if (isRecord(row) && row.type === 'control_response' && isRecord(row.response)
            && row.response.request_id === requestId && isRecord(row.response.response)) return row.response.response;
        }
      };
      await vi.waitFor(() => expect(Boolean(readReply()) || run.openAsks > 0).toBe(true));
      if (decision === 'approved' || decision === 'denied' || decision === 'abort' || decision === 'provider stop') {
        expect(run.openAsks).toBe(1);
        expect(Object.values(run.pendingAsks)).toMatchObject([{ tool: 'Bash', arguments: input }]);
        expect(readReply()).toBeUndefined();
        await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        if (decision === 'provider stop') {
          await emit({ type: 'system', subtype: 'task_notification', ...launch, tool_use_id: launchId, status: 'stopped' });
        } else {
          await run.answer(decision);
          expect(run.asked).toBe(1);
        }
      } else {
        expect(run.asked).toBe(0);
      }
      const approved = decision === 'approved';
      const reply = await vi.waitFor(() => {
        const response = readReply();
        expect(response).toMatchObject({ behavior: approved ? 'allow' : 'deny', ...(decision === 'abort' ? { interrupt: true } : {}) });
        return response;
      });
      if (reply?.behavior === 'allow') await writeFile(marker, 'child\n');
      if (approved) await expect(readFile(marker, 'utf8')).resolves.toBe('child\n');
      else await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(run.openAsks).toBe(0);
      expect(vendor.stops).toBe(0);
      expect(vendor.prompts).toHaveLength(1);
      expect(run.readRun()?.inputTurns?.occurrenceId).toBe(occurrenceId);
    } finally {
      await run.dispose();
    }
  }),
);

it.each([
  { name: 'a helper that blocks the turn', background: false },
  { name: 'a background helper of a helper that blocks the turn', background: false, nested: true },
  { name: 'a background helper of a background helper', background: true, nested: true },
  { name: 'a helper the next message continues', background: true, continued: true },
])('asks the person about a command of $name in a retained Run', testCase => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'Ask a helper', { permissionMode: 'default' });
  const agentId = 'a7fbfab768cab14d9';
  const childId = 'a91c2e0b7d5f4a368';
  const input = { command: 'echo child > child.txt', description: 'Write a file' };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const process = vendor.processes[0]!;
    const sessionId = vendor.prompts[0]!.conversation;
    const emit = (frame: object) => process.emit({ session_id: sessionId, uuid: randomUUID(), ...frame });
    const call = (id: string, name: string, toolInput: object, parent: string | null = null) => emit({ type: 'assistant', parent_tool_use_id: parent,
      ...(parent ? { agent_id: agentId } : {}),
      message: { id: `msg_${id}`, role: 'assistant', type: 'message', content: [{ type: 'tool_use', id, name, input: toolInput }] } });
    const started = (taskId: string, toolUseId: string, background: boolean, parentTaskId?: string) => emit({ type: 'system', subtype: 'task_started',
      task_id: taskId, tool_use_id: toolUseId, task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Look it up',
      is_backgrounded: background, spawn_depth: parentTaskId ? 2 : 1, ...(parentTaskId ? { parent_task_id: parentTaskId } : {}) });
    const ask = async (requestAgentId: string) => {
      const requestId = randomUUID();
      await emit({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'Bash',
        display_name: 'Bash', tool_use_id: `toolu_${requestAgentId}`, agent_id: requestAgentId, input } });
      const readReply = () => process.written.find(row => isRecord(row) && row.type === 'control_response' && isRecord(row.response)
        && row.response.request_id === requestId);
      await vi.waitFor(() => expect(Boolean(readReply()) || run.openAsks > 0).toBe(true));
      expect(readReply()).toBeUndefined();
      await run.answer('approved');
      await vi.waitFor(() => expect(readReply()).toMatchObject({ response: { response: { behavior: 'allow' } } }));
    };
    const finish = async () => {
      await vendor.say('The helper is on it.');
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
    };

    await call('toolu_launch', 'Agent', { description: 'Look it up', prompt: 'Say the word', subagent_type: 'general-purpose' });
    await started(agentId, 'toolu_launch', testCase.background);
    if (testCase.nested) {
      await call('toolu_nested', 'Agent', { description: 'Look it up', prompt: 'Say the word', subagent_type: 'general-purpose' }, 'toolu_launch');
      await started(childId, 'toolu_nested', true, agentId);
      if (testCase.background) await finish();
      await ask(childId);
    } else if (testCase.continued) {
      await finish();
      await emit({ type: 'system', subtype: 'task_notification', task_id: agentId, tool_use_id: 'toolu_launch', status: 'completed', summary: 'Done' });
      await run.send('Let the helper go on');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await call('toolu_continue', 'SendMessage', { to: agentId, message: 'Go on' });
      await emit({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_continue',
        content: 'Agent resumed in the background.' }] }, tool_use_result: { success: true, resumedAgentId: agentId } });
      await finish();
      await ask(agentId);
    } else await ask(agentId);
    expect(run.asked).toBe(1);
  } finally { await run.dispose(); }
}));

it('refuses a Claude helper of a retained Run after the person stopped its turn', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'Ask a helper', { permissionMode: 'default' });
  const agentId = 'a7fbfab768cab14d9';
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const process = vendor.processes[0]!;
    const emit = (frame: object) => process.emit({ session_id: vendor.prompts[0]!.conversation, uuid: randomUUID(), ...frame });
    await emit({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_launch', role: 'assistant', type: 'message', content: [{
      type: 'tool_use', id: 'toolu_launch', name: 'Agent', input: { description: 'Look it up', prompt: 'Say the word', run_in_background: true } }] } });
    await emit({ type: 'system', subtype: 'task_started', task_id: agentId, tool_use_id: 'toolu_launch', task_type: 'local_agent',
      subagent_type: 'general-purpose', description: 'Look it up', is_backgrounded: true, spawn_depth: 1 });
    await run.stop();
    expect(await run.outcome()).toMatchObject({ status: 'cancelled' });
    const requestId = randomUUID();
    await emit({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'Bash',
      display_name: 'Bash', tool_use_id: 'toolu_late', agent_id: agentId, input: { command: 'echo child > child.txt' } } });
    await vi.waitFor(() => expect(process.written.find(row => isRecord(row) && row.type === 'control_response' && isRecord(row.response)
      && row.response.request_id === requestId)).toMatchObject({ response: { response: { behavior: 'deny' } } }));
    expect(run.asked).toBe(0);
  } finally { await run.dispose(); }
}));
