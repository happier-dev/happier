import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { withClaudeEngine } from './claude';
import { openSession } from './host';

it.each([
  { label: 'owner approval', answer: 'approved' },
  { label: 'owner denial with automatic approvals enabled', answer: 'denied', initialPermission: 'yolo' },
  { label: 'owner approval after a starting turn with their own lower rights', answer: 'approved', limited: true },
  { label: 'Read only', permission: 'read-only' },
  { label: 'Plan', mode: 'plan' },
] as const)('handles Claude’s provider-started Bash request after background completion with $label', testCase => withClaudeEngine(async engine => {
  const { vendor, cwd } = engine;
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null, undefined, undefined, undefined,
    'initialPermission' in testCase ? testCase.initialPermission : 'default');
  const launch = { id: 'toolu_d9j8895e0a', task: 'bkr70p7bx', run: '0mya4dle3-a2475e6d', description: 'Write a file' };
  const outputFile = join(cwd, 'background.output');
  const marker = join(cwd, 'made.txt');
  try {
    await session.send('Start the background command.', 'limited' in testCase ? 'read-only' : undefined);
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const process = vendor.processes[0]!;
    const sessionId = vendor.prompts[0]!.conversation;
    const submit = process.written.find(row => !!row && typeof row === 'object' && Reflect.get(row, 'type') === 'user') as { uuid: string };
    const emit = (frame: object) => process.emit({ session_id: sessionId, uuid: randomUUID(), ...frame });
    const assistant = (id: string, content: object[]) => emit({
      type: 'assistant', parent_tool_use_id: null, message: { id, type: 'message', role: 'assistant', content },
    });
    const toolResult = (toolId: string, content: string, metadata: object, isError = false) => emit({
      type: 'user', parent_tool_use_id: null, message: {
        role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content, is_error: isError }],
      },
      tool_use_result: metadata,
    });
    const hook = (event: object) => emit({
      type: 'control_request', request_id: randomUUID(), request: {
        subtype: 'hook_callback', callback_id: 'happier-session-hook',
        input: { session_id: sessionId, cwd, transcript_path: join(cwd, `${sessionId}.jsonl`), ...event },
      },
    });
    const launchMessage = 'msg_8cqhcajrel';
    const tasks = [{ task_id: launch.task, run_id: launch.run, task_type: 'local_bash', description: launch.description }];
    // Recorded Claude Code 2.1.358. The tool result names the task that outlives the person’s turn.
    await assistant(launchMessage, [{ type: 'tool_use', id: launch.id, name: 'Bash',
      input: { command: 'sleep 5; echo COMMANDDONE', description: launch.description, run_in_background: true } }]);
    await emit({ type: 'system', subtype: 'background_tasks_changed', tasks });
    await emit({ type: 'system', subtype: 'task_started', ...tasks[0], tool_use_id: launch.id, is_backgrounded: true });
    await toolResult(launch.id, `Command running in background with ID: ${launch.task}.`,
      { stdout: '', stderr: '', interrupted: false, backgroundTaskId: launch.task, backgroundOutputPath: outputFile });
    await assistant('msg_launch_report', [{ type: 'text', text: 'SAYSTARTED.' }]);
    await hook({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'SAYSTARTED.', background_tasks: tasks, session_crons: [] });
    await emit({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', terminal_reason: 'completed',
      user_message_uuid: submit.uuid, queued_turn_count: 0, result: 'SAYSTARTED.' });
    await emit({ type: 'command_lifecycle', state: 'completed', command_uuid: submit.uuid });
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(session.working).toBe(false);
    expect(session.asked).toBe(0);

    if ('limited' in testCase || 'permission' in testCase) {
      const permission = 'permission' in testCase ? testCase.permission : 'default';
      await session.choosePermission(permission);
      expect(session.readMetadata()).toMatchObject({ permissionMode: permission });
    }
    if ('mode' in testCase) {
      await session.chooseMode(testCase.mode);
      expect(session.readMetadata()).toMatchObject({ sessionModeOverrideV1: { modeId: testCase.mode } });
    }

    await writeFile(outputFile, 'COMMANDDONE\n');
    const summary = 'Background command "Write a file" completed (exit code 0)';
    await emit({ type: 'system', subtype: 'task_updated', task_id: launch.task, run_id: launch.run, patch: { status: 'completed' } });
    await emit({ type: 'system', subtype: 'task_notification', task_id: launch.task, run_id: launch.run,
      tool_use_id: launch.id, status: 'completed', output_file: outputFile, summary });
    await emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    // The provider injects the task notification and starts a turn without a new App input.
    await hook({ hook_event_name: 'UserPromptSubmit', prompt_id: randomUUID(), prompt: [
      '<task-notification>', `<task-id>${launch.task}</task-id>`, `<tool-use-id>${launch.id}</tool-use-id>`,
      `<output-file>${outputFile}</output-file>`, '<status>completed</status>', `<summary>${summary}</summary>`, '</task-notification>',
    ].join('\n') });
    await emit({ type: 'system', subtype: 'status', status: 'requesting' });
    const wakeMessage = 'msg_zo3rloe0q2';
    await emit({ type: 'stream_event', parent_tool_use_id: null,
      event: { type: 'message_start', message: { id: wakeMessage, type: 'message', role: 'assistant', content: [] } } });
    await assistant(wakeMessage, [{ type: 'text', text: 'It ended, I write.' }]);
    await vi.waitFor(() => expect(session.working).toBe(true));

    const wakeTool = 'toolu_99wfs8hmnv';
    const requestId = randomUUID();
    const input = { command: 'echo made > made.txt', description: 'Write a file' };
    await assistant(wakeMessage, [{ type: 'tool_use', id: wakeTool, name: 'Bash', input }]);
    await emit({ type: 'control_request', request_id: requestId, request: {
      subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash', input,
      tool_use_id: wakeTool, blocked_path: marker, description: input.description,
    } });
    const readReply = () => {
      const response = process.written.find((row): row is {
        type: 'control_response'; response: { request_id: string; response: { behavior: string; message?: string } };
      } => typeof row === 'object' && row !== null && 'type' in row && row.type === 'control_response'
        && 'response' in row && typeof row.response === 'object' && row.response !== null
        && 'request_id' in row.response && row.response.request_id === requestId);
      return response?.response.response;
    };

    await vi.waitFor(() => expect(Boolean(readReply()) || session.openAsks > 0).toBe(true));
    expect(vendor.prompts).toHaveLength(1);
    if ('answer' in testCase) {
      expect(session.openAsks).toBe(1);
      expect(session.working).toBe(true);
      expect(readReply()).toBeUndefined();
      expect(Object.values(session.pendingAsks)[0]?.nativeChoices?.choices.map(choice => [choice.id, choice.scope])).toEqual([
        ['allow', 'once'], ['deny', 'once'], ['stop', 'once'],
      ]);
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      await session.answer(testCase.answer);
      expect(session.asked).toBe(1);
    } else {
      expect(session.asked).toBe(0);
    }
    const approved = 'answer' in testCase && testCase.answer === 'approved';
    await vi.waitFor(() => expect(readReply()).toMatchObject({ behavior: approved ? 'allow' : 'deny' }));
    if (readReply()?.behavior === 'allow') await writeFile(marker, 'made\n');
    await toolResult(wakeTool, approved ? '' : readReply()?.message ?? '', {}, !approved);
    await vendor.finishTurn();
    if (approved) await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
    else await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await session.dispose();
  }
}));
