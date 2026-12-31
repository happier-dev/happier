import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { expect, vi } from 'vitest';

import { withKimiPlanEngine } from './acp';
import { withClaudeEngine } from './claude';
import type { startRun } from './host';
import { withOpenCodeEngine } from './opencode';

type Engine = Parameters<typeof startRun>[0];
type Conversation = Pick<Awaited<ReturnType<typeof startRun>>, 'outcome'> & Readonly<{ working: boolean | Promise<boolean> }>;
type WakeCase<E extends Engine = Engine> = (engine: E, started: Readonly<{
  /**
   * The newest message's answer ends with a command still running. The command ends, the Agent goes on by itself and asks
   * to write; `write` runs when it may.
   */
  wakeAndAsk(conversation: Conversation, write: () => Promise<void>): Promise<Readonly<{ reply: Promise<'allowed' | 'refused'> }>>;
}>) => Promise<void>;

const COMMAND = 'echo made > made.txt';

const withClaude = (use: WakeCase) => withClaudeEngine(engine => use(engine, {
  async wakeAndAsk(conversation, write) {
    const { vendor, cwd } = engine;
    const process = vendor.processes.at(-1)!;
    const sessionId = vendor.prompts.at(-1)!.conversation;
    const submit = process.written.findLast(row => !!row && typeof row === 'object' && Reflect.get(row, 'type') === 'user') as { uuid: string };
    const emit = (frame: object) => process.emit({ session_id: sessionId, uuid: randomUUID(), ...frame });
    const assistant = (id: string, content: object[]) => emit({
      type: 'assistant', parent_tool_use_id: null, message: { id, type: 'message', role: 'assistant', content } });
    const hook = (event: object) => emit({ type: 'control_request', request_id: randomUUID(), request: {
      subtype: 'hook_callback', callback_id: 'happier-session-hook',
      input: { session_id: sessionId, cwd, transcript_path: join(cwd, `${sessionId}.jsonl`), ...event } } });
    const launch = 'toolu_d9j8895e0a';
    const outputFile = join(cwd, 'background.output');
    const task = { task_id: 'bkr70p7bx', run_id: '0mya4dle3-a2475e6d', task_type: 'local_bash', description: 'Wait' };
    // Recorded Claude Code 2.1.358, as in claudeWakePermission.composed.test.ts.
    await assistant('msg_8cqhcajrel', [{ type: 'tool_use', id: launch, name: 'Bash',
      input: { command: 'sleep 5', description: 'Wait', run_in_background: true } }]);
    await emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] });
    await emit({ type: 'system', subtype: 'task_started', ...task, tool_use_id: launch, is_backgrounded: true });
    await emit({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result',
      tool_use_id: launch, content: `Command running in background with ID: ${task.task_id}.`, is_error: false }] },
    tool_use_result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: task.task_id, backgroundOutputPath: outputFile } });
    await assistant('msg_launch_report', [{ type: 'text', text: 'Started.' }]);
    await emit({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', terminal_reason: 'completed',
      user_message_uuid: submit.uuid, queued_turn_count: 0, result: 'Started.' });
    await emit({ type: 'command_lifecycle', state: 'completed', command_uuid: submit.uuid });
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(async () => expect(await conversation.working).toBe(false));

    await writeFile(outputFile, 'done\n');
    const summary = 'Background command "Wait" completed (exit code 0)';
    await emit({ type: 'system', subtype: 'task_updated', task_id: task.task_id, run_id: task.run_id, patch: { status: 'completed' } });
    await emit({ type: 'system', subtype: 'task_notification', task_id: task.task_id, run_id: task.run_id,
      tool_use_id: launch, status: 'completed', output_file: outputFile, summary });
    await emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    await hook({ hook_event_name: 'UserPromptSubmit', prompt_id: randomUUID(), prompt: [
      '<task-notification>', `<task-id>${task.task_id}</task-id>`, `<tool-use-id>${launch}</tool-use-id>`,
      `<output-file>${outputFile}</output-file>`, '<status>completed</status>', `<summary>${summary}</summary>`, '</task-notification>',
    ].join('\n') });
    await emit({ type: 'system', subtype: 'status', status: 'requesting' });
    await emit({ type: 'stream_event', parent_tool_use_id: null,
      event: { type: 'message_start', message: { id: 'msg_wake', type: 'message', role: 'assistant', content: [] } } });
    await assistant('msg_wake', [{ type: 'text', text: 'It ended, I write.' }]);
    await vi.waitFor(async () => expect(await conversation.working).toBe(true));
    const input = { command: COMMAND, description: 'Write a file' };
    const requestId = randomUUID();
    await assistant('msg_wake', [{ type: 'tool_use', id: 'toolu_99wfs8hmnv', name: 'Bash', input }]);
    await emit({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'Bash',
      display_name: 'Bash', input, tool_use_id: 'toolu_99wfs8hmnv', blocked_path: join(cwd, 'made.txt'), description: input.description } });
    return { reply: vi.waitFor(() => {
      const reply = process.written.find((row): row is { response: { request_id: string; response?: { behavior?: string } } } =>
        !!row && typeof row === 'object' && Reflect.get(row, 'type') === 'control_response'
        && (Reflect.get(row, 'response') as { request_id?: string } | undefined)?.request_id === requestId);
      if (!reply) throw new Error('Claude still waits for its answer');
      return reply.response.response?.behavior === 'allow' ? 'allowed' as const : 'refused' as const;
    }, { timeout: 10_000 }).then(async reply => { if (reply === 'allowed') await write(); return reply; }) };
  },
}));

const withOpenCode = (use: WakeCase) => withOpenCodeEngine(engine => use(engine, {
  async wakeAndAsk(conversation, write) {
    const { vendor } = engine;
    const shell = vendor.launchBackgroundShell('echo SHELL_DONE');
    await vendor.say('Started.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(async () => expect(await conversation.working).toBe(false));
    vendor.finishBackgroundShell(shell, { state: 'completed', exit: 0, output: 'SHELL_DONE\n' }, 'wake');
    await vi.waitFor(async () => expect(await conversation.working).toBe(true));
    return { reply: vendor.askForTool({ name: 'Bash', input: { command: COMMAND } }, write)
      .then(reply => reply === 'allowed' ? 'allowed' as const : 'refused' as const) };
  },
}), 'managed-v2');

export const KIMI_WAKE_TEXT = 'It ended, I write.';
type KimiEngine = Parameters<Parameters<typeof withKimiPlanEngine>[0]>[0];
export const withKimiBackgroundWake = (use: WakeCase<KimiEngine>, withEngine = withKimiPlanEngine) => withEngine(engine => use(engine, {
  async wakeAndAsk(conversation, write) {
    const { vendor, cwd } = engine;
    const native = vendor.captureAcpPrompt();
    const journal = join(engine.env!.KIMI_CODE_HOME!, 'sessions', 'workspace', native.sessionId, 'agents', 'main', 'wire.jsonl');
    const record = (value: object) => appendFileSync(journal, `${JSON.stringify({ agentId: 'main', ...value })}\n`);
    const turnId = (await readFile(journal, 'utf8')).split('"turn.prompt"').length - 2;
    const launch = { toolCallId: `${turnId}:tool-1`, title: 'Bash', kind: 'execute' };
    native.notify('session/update', { sessionUpdate: 'tool_call', ...launch, status: 'pending' });
    native.notify('session/update', { sessionUpdate: 'tool_call_update', ...launch, status: 'completed' });
    // The host names the background task by the call it saw over ACP, and nothing outside shows when it did.
    await setTimeout(300);
    record({ type: 'context.append_loop_event', event: { type: 'tool.call', uuid: 'call', turnId: `${turnId}`, step: 1, stepUuid: 'step',
      toolCallId: 'tool-1', name: 'Bash', args: {} } });
    record({ type: 'task.started', info: { taskId: 'task', kind: 'process', detached: true, parentToolCallId: 'tool-1', status: 'running' } });
    await vendor.say('Started.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });

    // Kimi numbers and records the turn it starts by itself in its journal; the question arrives over ACP.
    record({ type: 'turn.prompt', turnId: turnId + 1, origin: { kind: 'task', taskId: 'task', status: 'completed' } });
    record({ type: 'context.append_loop_event', event: { type: 'content.part', turnId: `${turnId + 1}`, part: { type: 'text', text: KIMI_WAKE_TEXT } } });
    await vi.waitFor(async () => expect(await conversation.working).toBe(true), { timeout: 5_000 });
    const text = (value: string) => ({ type: 'content', content: { type: 'text', text: value } });
    return { reply: native.requestPermission({
      sessionId: native.sessionId,
      options: [
        { optionId: 'approve_once', name: 'Approve once', kind: 'allow_once' },
        { optionId: 'approve_always', name: 'Approve for this session', kind: 'allow_always' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
      toolCall: { toolCallId: `${turnId + 1}:toolu_a32x06vl12`, title: 'Bash',
        content: [text(COMMAND), text(`Working directory\n${cwd}`), text(`Requesting approval to Running: ${COMMAND}`)] },
    }).then(async reply => {
      const { optionId } = (reply as { outcome: { optionId?: string } }).outcome;
      if (!optionId?.startsWith('approve')) return 'refused' as const;
      await write();
      return 'allowed' as const;
    }) };
  },
}));

/** The recorded way each engine goes on by itself after a background command and asks for a tool. */
export const BACKGROUND_WAKES = [
  { agent: 'Claude', withWake: withClaude },
  { agent: 'OpenCode 2', withWake: withOpenCode },
  { agent: 'Kimi', withWake: withKimiBackgroundWake },
] as const;
