import { describe, expect, it, vi } from 'vitest';

import { createCodexAppServerToolEventProjector, projectCodexAppServerToolEventsFromNotification } from './toolEvents.js';

// Shapes and order from Codex CLI 0.177.3 (`ItemGuardianApprovalReviewCompletedNotification`).
describe('automatic approval review', () => {
  const setup = () => {
    const projector = createCodexAppServerToolEventProjector();
    return (method: string, notificationParams: object) => projector.project({ method, scopeId: 'turn', notificationParams });
  };
  const command = { type: 'commandExecution', id: 'command-1', command: 'rm -rf build', cwd: '/work', status: 'inProgress', aggregatedOutput: null, exitCode: null };
  const review = (status: string, overrides: object = {}) => ({ threadId: 'thread', turnId: 'turn', startedAtMs: 1, completedAtMs: 2,
    reviewId: 'review-1', targetItemId: 'command-1', decisionSource: 'agent',
    review: { status, riskLevel: null, userAuthorization: null, rationale: null },
    action: { type: 'command', source: 'shell', command: 'rm -rf build', cwd: '/work' }, ...overrides });
  const REVIEWED = 'item/autoApprovalReview/completed';

  it.each([
    ['denied', 'declined', { riskLevel: 'high', rationale: 'It deletes files.' }, "Codex's automatic review refused this (high risk): It deletes files."],
    ['denied', 'declined', { riskLevel: 'unheard-of', rationale: null }, "Codex's automatic review refused this."],
    ['timedOut', 'failed', {}, "Codex's automatic review took too long, so this was refused."],
    ['aborted', 'declined', {}, "Codex's automatic review was stopped, so this was refused."],
  ])('says on the command row that a review ended %s', (status, itemStatus, facts, failureReason) => {
    const project = setup();
    const events = [
      ...project('item/started', { item: command }),
      ...project(REVIEWED, review(status, { review: { status, riskLevel: null, userAuthorization: null, rationale: null, ...facts } })),
      ...project('item/completed', { item: { ...command, status: itemStatus } }),
      ...project('turn/completed', { turn: { status: 'completed' } }),
    ];
    expect(events).toMatchObject([
      { type: 'tool-call', callId: 'command-1', name: 'Bash' },
      { type: 'tool-result', callId: 'command-1', isError: true, output: { status: itemStatus, failureReason } },
    ]);
  });

  it.each(['approved', 'inProgress', 'some-later-status'])('adds nothing for a review that is %s', status => {
    const project = setup();
    const run = (reviewed: boolean) => [
      ...project('item/started', { item: command }),
      ...(reviewed ? project(REVIEWED, review(status)) : []),
      ...project('item/completed', { item: { ...command, status: 'completed', exitCode: 0 } }),
      ...project('turn/completed', { turn: { status: 'completed' } }),
    ];
    expect(run(true)).toEqual(run(false));
  });

  it.each([
    [{ type: 'networkAccess', target: 'https://example.com:443', host: 'example.com', protocol: 'https', port: 443 }, null, 'WebFetch', { url: 'https://example.com:443' }],
    [{ type: 'execve', source: 'shell', program: '/bin/rm', argv: ['rm', 'a'], cwd: '/work' }, null, 'Bash', { command: 'rm a', cwd: '/work' }],
    // The item is the terminal that keeps running; only this input was refused.
    [{ type: 'writeStdin', approvalId: 'a', processId: '1', stdin: 'yes\n', cwd: '/work' }, 'command-1', 'Bash', { command: 'yes\n', cwd: '/work' }],
    [{ type: 'requestPermissions', reason: 'needs it', permissions: { network: null } }, null, 'codex_permissions', { reason: 'needs it' }],
  ])('gives a refusal without a command row of its own its own row (%o)', (action, targetItemId, name, input) => {
    const project = setup();
    const started = project('item/started', { item: command });
    expect(project(REVIEWED, review('denied', { action, targetItemId }))).toMatchObject([
      { type: 'tool-call', callId: 'review-1', name, input },
      { type: 'tool-result', callId: 'review-1', isError: true, output: { failureReason: expect.stringContaining('refused this') } },
    ]);
    expect(started).toHaveLength(1);
    const completed = project('item/completed', { item: { ...command, status: 'completed', exitCode: 0 } });
    expect(completed).toMatchObject([{ type: 'tool-result', callId: 'command-1', isError: false }]);
  });

  it('keeps a refusal whose item never completes when the turn ends', () => {
    const project = setup();
    expect(project(REVIEWED, review('denied', { targetItemId: 'mcp-1', action: { type: 'mcpToolCall', server: 'files', toolName: 'delete',
      connectorId: null, connectorName: null, toolTitle: null } }))).toEqual([]);
    expect(project('turn/completed', { turn: { status: 'completed' } })).toMatchObject([
      { type: 'tool-call', callId: 'mcp-1', name: 'mcp__files__delete' },
      { type: 'tool-result', callId: 'mcp-1', isError: true },
    ]);
  });
});

describe('projectCodexAppServerToolEventsFromNotification', () => {
  it.each([
    { commands: ['declined'], scriptError: false },
    { commands: [], scriptError: true },
    { commands: ['failed'], scriptError: true },
    { commands: ['failed', 'declined'], scriptError: true },
    { commands: ['declined', 'failed'], scriptError: true },
  ])('preserves the script failure when warranted by its child outcomes ($commands)', ({ commands, scriptError }) => {
    const projector = createCodexAppServerToolEventProjector();
    const project = (method: string, item: Record<string, unknown>) => projector.project({
      method, scopeId: 'turn', notificationParams: { item },
    });
    const raw = (item: Record<string, unknown>) => project('rawResponseItem/completed', item);
    raw({ type: 'custom_tool_call', call_id: 'exec', name: 'exec', input: 'await tools.exec_command({cmd:"pwd"});' });
    for (const [index, status] of commands.entries()) {
      const command = { type: 'commandExecution', id: `command-${index}`, command: 'pwd' };
      project('item/started', { ...command, status: 'inProgress' });
      expect(project('item/completed', { ...command, status })).toMatchObject([
        { type: 'tool-result', callId: command.id, output: { status }, sidechainId: 'exec' },
      ]);
    }
    const output = [{ type: 'input_text', text: 'Script failed\nOutput:\n' }];
    const events = raw({ type: 'custom_tool_call_output', call_id: 'exec', output });
    const result = events.find(event => event.type === 'tool-result');
    expect(result).toMatchObject({ callId: 'exec', output: { output } });
    expect(result?.isError === true).toBe(scriptError);
  });

  describe('Script commands during concurrent cells', () => {
    const relayCode = 'const result = await tools.exec_command({cmd:"pwd"}); text(result.output);';
    const groupCode = 'for (let i = 0; i < 3; i++) await tools.exec_command({cmd:"pwd"});';
    const backgroundCode = 'await tools.exec_command({cmd:"sleep 1"}); text("background done");';
    const setup = () => {
      const projector = createCodexAppServerToolEventProjector();
      const project = (method: string, item?: Record<string, unknown>) => projector.project({
        method, scopeId: 'turn', notificationParams: { item },
      });
      const raw = (item: Record<string, unknown>) => project('rawResponseItem/completed', item);
      return {
        start: (call_id: string, input: string) => raw({ type: 'custom_tool_call', call_id, name: 'exec', input }),
        answer: (call_id: string, output: string) => raw({ type: 'custom_tool_call_output', call_id, output }),
        wait: (call_id: string, cell_id: string) => raw({
          type: 'function_call', call_id, name: 'wait', arguments: JSON.stringify({ cell_id }),
        }),
        waitAnswer: (call_id: string, output: string) => raw({ type: 'function_call_output', call_id, output }),
        command: (id: string) => {
          const item = { id, type: 'commandExecution', command: 'pwd' };
          return [
            ...project('item/started', { ...item, status: 'inProgress' }),
            ...project('item/completed', { ...item, status: 'completed', exitCode: 0 }),
          ];
        },
        finish: () => project('turn/completed'),
      };
    };

    it.each([
      { code: relayCode, commands: ['command-1'], names: ['Bash'], parent: null },
      { code: groupCode, commands: ['command-1', 'command-2', 'command-3'], names: ['Script'], parent: 'foreground' },
    ])('groups $commands while an earlier Script is yielded', ({ code, commands, names, parent }) => {
      const { start, answer, wait, waitAnswer, command, finish } = setup();
      start('background', backgroundCode);
      const yielded = answer('background', 'Script running with cell ID 3');
      start('foreground', code);
      const foreground = [...commands.flatMap(command), ...answer('foreground', 'Script completed')];
      const calls = foreground.filter(event => event.type === 'tool-call');
      expect(calls.filter(event => event.sidechainId === null).map(event => event.name)).toEqual(names);
      expect(calls.filter(event => event.name === 'Bash').map(event => [event.callId, event.sidechainId]))
        .toEqual(commands.map(id => [id, parent]));
      expect(foreground.filter(event => event.type === 'tool-result' && commands.includes(event.callId))
        .map(event => [event.callId, event.sidechainId])).toEqual(commands.map(id => [id, parent]));

      wait('background-wait', '3');
      const later = [...waitAnswer('background-wait', 'Script completed\nbackground done'), ...finish()];
      expect([...yielded, ...later]).toMatchObject([
        { type: 'tool-call', callId: 'background', name: 'Script' },
        { type: 'tool-result', callId: 'background', output: { output: 'Script completed\nbackground done' } },
      ]);
    });

    it('links commands to the Script being waited on and releases it after another yield', () => {
      const { start, answer, wait, waitAnswer, command } = setup();
      start('first', backgroundCode);
      answer('first', 'Script running with cell ID 3');
      start('second', backgroundCode);
      answer('second', 'Script running with cell ID 4');

      wait('wait-1', '3');
      expect(command('during-wait')).toMatchObject([
        { type: 'tool-call', callId: 'during-wait', sidechainId: 'first' },
        { type: 'tool-result', callId: 'during-wait', sidechainId: 'first' },
      ]);
      waitAnswer('wait-1', 'Script running with cell ID 3');
      expect(command('between-waits')).toMatchObject([
        { type: 'tool-call', callId: 'between-waits', sidechainId: null },
        { type: 'tool-result', callId: 'between-waits', sidechainId: null },
      ]);
    });

    it('links a command between waits to the only unfinished Script', () => {
      const { start, answer, wait, waitAnswer, command } = setup();
      start('background', backgroundCode);
      answer('background', 'Script running with cell ID 3');
      wait('wait-1', '3');
      waitAnswer('wait-1', 'Script running with cell ID 3');

      expect(command('between-waits')).toMatchObject([
        { type: 'tool-call', callId: 'between-waits', sidechainId: 'background' },
        { type: 'tool-result', callId: 'between-waits', sidechainId: 'background' },
      ]);
      wait('wait-2', '3');
      expect(waitAnswer('wait-2', 'Script completed')).toMatchObject([
        { type: 'tool-result', callId: 'background' },
      ]);
    });

    it.each(['Script completed', 'Script failed: example', 'Script terminated'])(
      'leaves a command unlinked after %s',
      (output) => {
        const { start, answer, wait, waitAnswer, command } = setup();
        start('background', backgroundCode);
        answer('background', 'Script running with cell ID 3');
        wait('wait-1', '3');
        waitAnswer('wait-1', output);

        expect(command('after-end')).toMatchObject([
          { type: 'tool-call', callId: 'after-end', sidechainId: null },
          { type: 'tool-result', callId: 'after-end', sidechainId: null },
        ]);
      },
    );

    it('leaves every command visible and unlinked when two Scripts are active', () => {
      const { start, answer, wait, waitAnswer, command, finish } = setup();
      start('first', backgroundCode);
      answer('first', 'Script running with cell ID 3');
      wait('wait-1', '3');
      start('second', groupCode);

      expect([...command('one'), ...command('two')]).toMatchObject([
        { type: 'tool-call', callId: 'one', sidechainId: null },
        { type: 'tool-result', callId: 'one', sidechainId: null },
        { type: 'tool-call', callId: 'two', sidechainId: null },
        { type: 'tool-result', callId: 'two', sidechainId: null },
      ]);
      waitAnswer('wait-1', 'Script completed');
      answer('second', 'Script completed');
      expect(finish()).toEqual([]);
    });
  });

  it('settles a yielded Script with its wait output and nested native calls', () => {
    const projector = createCodexAppServerToolEventProjector();
    const project = (method: string, item?: Record<string, unknown>) => projector.project({
      method, scopeId: 'turn', notificationParams: { item },
    });
    const raw = (item: Record<string, unknown>) => project('rawResponseItem/completed', item);
    const input = 'const a = await tools.exec_command({cmd:"pwd"}); text(a.stdout.trim());';
    const events = [
      ...raw({ type: 'custom_tool_call', call_id: 'exec', name: 'exec', input }),
      ...raw({ type: 'custom_tool_call_output', call_id: 'exec', output: 'Script running with cell ID 3' }),
      ...raw({ type: 'function_call', call_id: 'wait', name: 'wait', arguments: '{"cell_id":"3"}' }),
      ...project('item/completed', { id: 'command', type: 'commandExecution', command: 'pwd', aggregatedOutput: '/work\n' }),
      ...raw({ type: 'function_call_output', call_id: 'wait', output: 'Script completed\n/work' }),
      ...project('turn/completed'),
    ];
    expect(events).toMatchObject([
      { type: 'tool-call', callId: 'exec', name: 'Script', input: { code: input, cellId: '3', language: 'javascript', origin: 'native' } },
      { type: 'tool-call', callId: 'command', name: 'Bash', sidechainId: 'exec' },
      { type: 'tool-result', callId: 'command', sidechainId: 'exec' },
      { type: 'tool-result', callId: 'exec', output: { output: 'Script completed\n/work' } },
    ]);
  });

  it.each([
    { code: 'text(6 * 7);', native: false, names: ['Script'] },
    { code: 'await tools.exec_command({cmd:"pwd"});', native: true, names: ['Script', 'Bash'] },
    { code: 'const result = await tools.exec_command({cmd:"pwd"}); result.stdout.trim();', native: true, names: ['Script', 'Bash'] },
  ])('projects $code with its Script card', ({ code, native, names }) => {
    const projector = createCodexAppServerToolEventProjector();
    const project = (method: string, item?: Record<string, unknown>) => projector.project({
      method, scopeId: 'turn', notificationParams: { item },
    });
    const events = [
      ...project('rawResponseItem/completed', { type: 'custom_tool_call', call_id: 'exec', name: 'exec', input: code }),
      ...(native ? project('item/completed', { id: 'command', type: 'commandExecution', command: 'pwd', exitCode: 0 }) : []),
      ...project('rawResponseItem/completed', { type: 'custom_tool_call_output', call_id: 'exec', output: native ? 'Script completed' : 'Script completed\n42' }),
      ...project('turn/completed'),
    ];
    expect(events.flatMap(event => event.type === 'tool-call' ? [event.name] : [])).toEqual(names);
  });

  it.each([
    { status: 'completed', settled: true, output: '', names: ['Bash'] },
    { status: 'failed', settled: true, output: '', names: ['Bash', 'Script'] },
    { status: 'completed', settled: false, output: '', names: ['Bash', 'Script'] },
    { status: 'completed', settled: true, output: '\nextra script output', names: ['Bash', 'Script'] },
  ])('preserves a yielded command-output relay according to $status and its native result ($names)', ({
    status, settled, output, names,
  }) => {
    const projector = createCodexAppServerToolEventProjector();
    const project = (method: string, notificationParams: object) => projector.project({
      method, scopeId: 'turn', notificationParams,
    });
    const raw = (item: Record<string, unknown>) => project('rawResponseItem/completed', { item });
    const command = { id: 'command', type: 'commandExecution', command: 'pwd' };
    const events = [
      ...raw({ type: 'custom_tool_call', call_id: 'exec', name: 'exec', input: 'const response = await tools.exec_command({cmd:"pwd"}); text(response.output);' }),
      ...project('item/started', { item: command }),
      ...raw({ type: 'custom_tool_call_output', call_id: 'exec', output: `Script running with cell ID 3${output}` }),
      ...(settled ? project('item/completed', { item: { ...command, exitCode: 0, aggregatedOutput: '/work\n' } }) : []),
      ...project('turn/completed', { turn: { status } }),
    ];
    expect(events.flatMap(event => event.type === 'tool-call' ? [event.name] : []).sort()).toEqual(names);
    if (names.length === 1) {
      expect(events).toMatchObject([
        { type: 'tool-call', callId: 'command', sidechainId: null },
        { type: 'tool-result', callId: 'command', sidechainId: null, output: { aggregatedOutput: '/work\n', exitCode: 0 } },
      ]);
    }
    if (output) {
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool-result', callId: 'exec', output: { output: `Script running with cell ID 3${output}` } }));
    }
    if (!settled) {
      expect(projector.project({
        method: 'item/completed', scopeId: 'turn', lateResultOnly: true,
        notificationParams: { item: { ...command, exitCode: 0, aggregatedOutput: '/work\n' } },
      })).toMatchObject([{ type: 'tool-result', callId: 'command', sidechainId: null }]);
    }
  });

  it('parents each call across exec and wait without retaining a second top-level copy', () => {
    const projector = createCodexAppServerToolEventProjector();
    const project = (method: string, item?: Record<string, unknown>) => projector.project({
      method, scopeId: 'turn', notificationParams: { item },
    });
    const raw = (item: Record<string, unknown>) => project('rawResponseItem/completed', item);
    const children = (start: number) => Array.from({ length: 10 }, (_, idx) => {
      const callId = `command-${start + idx}`;
      return project('item/completed', { id: callId, type: 'commandExecution', command: 'pwd', exitCode: 0 });
    }).flat();
    const events = [
      ...raw({ type: 'custom_tool_call', call_id: 'exec', name: 'exec', input: 'for (let i = 0; i < 20; i++) await tools.exec_command({cmd:"pwd"});' }),
      ...children(0),
      ...raw({ type: 'custom_tool_call_output', call_id: 'exec', output: 'Script running with cell ID 3' }),
      ...raw({ type: 'function_call', call_id: 'wait', name: 'wait', arguments: '{"cell_id":"3"}' }),
      ...children(10),
      ...raw({ type: 'function_call_output', call_id: 'wait', output: 'Script completed' }),
      ...project('turn/completed'),
    ];
    expect(events.filter(event => event.callId === 'exec')).toMatchObject([
      { type: 'tool-call', name: 'Script' },
      { type: 'tool-result' },
    ]);
    expect(events.filter(event => event.sidechainId === 'exec')).toHaveLength(40);
    expect(events.filter(event => event.callId !== 'exec')).toHaveLength(40);
  });

  // Codex 0.177.3 keeps such a command running past its turn; Stop asks it to end the command with SIGTERM.
  it.each([[143, 'interrupted', undefined], [1, 'failed', true]])('says how a command ended after its turn (exit code %s)', (exitCode, status, isError) => {
    const projector = createCodexAppServerToolEventProjector();
    const command = { type: 'commandExecution', id: 'server', command: 'npm start', status: 'inProgress', exitCode: null };
    projector.project({ method: 'item/started', scopeId: 'turn', notificationParams: { item: command } });
    projector.project({ method: 'turn/interrupted', scopeId: 'turn', notificationParams: null });
    const [result] = projector.project({ method: 'item/completed', scopeId: 'turn', lateResultOnly: true,
      notificationParams: { item: { ...command, status: 'failed', exitCode } } });
    expect(result).toMatchObject({ type: 'tool-result', callId: 'server', output: { status, exitCode } });
    expect(result?.type === 'tool-result' && result.isError).toBe(isError);
  });

  it('flushes completed non-yielding Script before the next script and streams a relayed command live before turn/completed', () => {
    const projector = createCodexAppServerToolEventProjector();
    const project = (method: string, item?: Record<string, unknown>) => projector.project({
      method, scopeId: 'turn', notificationParams: { item },
    });
    const raw = (item: Record<string, unknown>) => project('rawResponseItem/completed', item);

    // 1. Non-yielding multi-line script completes immediately on custom_tool_call_output (before turn/completed).
    expect(raw({ type: 'custom_tool_call', call_id: 'exec-1', name: 'exec', input: 'text(6 * 7);' })).toEqual([]);
    const firstDone = raw({ type: 'custom_tool_call_output', call_id: 'exec-1', output: 'Script completed\n42' });
    expect(firstDone).toMatchObject([
      { type: 'tool-call', callId: 'exec-1', name: 'Script' },
      { type: 'tool-result', callId: 'exec-1', output: { output: 'Script completed\n42' } },
    ]);

    // 2. A command-output relay emits its inner tool-call immediately on item/started so live approvals render.
    expect(raw({ type: 'custom_tool_call', call_id: 'exec-2', name: 'exec', input: 'const r = await tools.exec_command({cmd:"pwd"}); text(r.output);' })).toEqual([]);
    const liveInner = project('item/started', { id: 'cmd-live', type: 'commandExecution', command: 'pwd' });
    expect(liveInner).toMatchObject([{ type: 'tool-call', callId: 'cmd-live', name: 'Bash', sidechainId: null }]);
    const liveResult = project('item/completed', { id: 'cmd-live', type: 'commandExecution', command: 'pwd', exitCode: 0 });
    expect(liveResult).toMatchObject([{ type: 'tool-result', callId: 'cmd-live', sidechainId: null }]);
    expect(raw({ type: 'custom_tool_call_output', call_id: 'exec-2', output: 'Script completed' })).toEqual([]);
    expect(project('turn/completed')).toEqual([]);
  });

  it.each([
    { id: 'activity', type: 'subAgentActivity', kind: 'interacted', agentThreadId: 'child' },
    { id: 'collab', type: 'collabAgentToolCall', tool: 'send_input', status: 'completed', agentsStates: { child: { status: 'running' } } },
    { id: 'dynamic', type: 'dynamicToolCall', tool: 'lookup', arguments: { query: 'facts' }, contentItems: [{ type: 'text', text: 'found' }], success: false },
  ])('projects native $type through the shared history and live owner', item => {
    const projected = projectCodexAppServerToolEventsFromNotification({ method: 'item/completed', notificationParams: { item } });
    expect(projected).toMatchObject([
      { type: 'tool-call', callId: item.id, name: item.type === 'subAgentActivity' ? item.type : item.tool },
      { type: 'tool-result', callId: item.id },
    ]);
    const scoped = createCodexAppServerToolEventProjector();
    const notify = (method: string) => scoped.project({ scopeId: 'turn', method, notificationParams: { item } });
    expect(notify('item/started')).toEqual([projected[0]]);
    expect(notify('item/completed')).toEqual([projected[1]]);
    expect(notify('item/completed')).toEqual([]);
    if (item.type === 'dynamicToolCall') expect(projected[1]).toMatchObject({ isError: true, output: { contentItems: item.contentItems } });
    if (item.type === 'subAgentActivity') expect(projected[0]).toMatchObject({ input: { kind: item.kind, agentThreadId: item.agentThreadId } });
  });

  // Shapes generated by codex-cli 0.162.1 app-server generate-ts.
  it('projects native web searches, image views and sleeps through history and scoped live events', () => {
    const action = { type: 'search', query: 'fused kernels', queries: ['fused kernels'] };
    const results = [{ title: 'Fusion benchmark', url: 'https://example.invalid/bench', snippet: 'Compared.' }];
    const search = { id: 'search', type: 'webSearch', query: 'fused kernels', action, results };
    const view = { id: 'view', type: 'imageView', path: '/repo/plot.png' };
    const sleep = { id: 'sleep', type: 'sleep', durationMs: 30_000 };
    const project = (method: string, item: Record<string, unknown>) => projectCodexAppServerToolEventsFromNotification({
      method, notificationParams: { item },
    });
    expect(project('item/started', { ...search, query: '', action: null, results: null })).toEqual([]);
    for (const [item, name, input, output] of [
      [search, 'WebSearch', { query: search.query, action }, { results }],
      [view, 'view_image', { path: view.path }, {}],
      [sleep, 'sleep', { durationMs: sleep.durationMs }, {}],
    ] as const) {
      const call = { type: 'tool-call', callId: item.id, name, input, sidechainId: null };
      const result = { type: 'tool-result', callId: item.id, output, sidechainId: null };
      expect(project('item/completed', item)).toEqual([call, result]);
      const scoped = createCodexAppServerToolEventProjector();
      const notify = (method: string, value: Record<string, unknown>) => scoped.project({
        scopeId: 'turn', method, notificationParams: { item: value },
      });
      expect(notify('item/started', item)).toEqual(item.type === 'webSearch' ? [] : [call]);
      expect(notify('item/completed', item)).toEqual(item.type === 'webSearch' ? [call, result] : [result]);
      expect(notify('item/completed', item)).toEqual([]);
    }
    expect(project('item/completed', { ...search, action: null, results: null })[1])
      .toMatchObject({ output: { results: null } });
    expect(project('item/completed', { type: 'webSearch', query: 'missing identity', action, results })).toEqual([]);
  });

  it('preserves native aggregated command output as stdout without treating it as input', () => {
    const events = projectCodexAppServerToolEventsFromNotification({ method: 'item/completed', notificationParams: {
      item: { id: 'native-command', type: 'commandExecution', command: 'pwd', aggregatedOutput: '/repo\n', exitCode: 0 },
    } });
    expect(events).toEqual([
      expect.objectContaining({ type: 'tool-call', input: { cmd: 'pwd' } }),
      expect.objectContaining({ type: 'tool-result', output: expect.objectContaining({ stdout: '/repo\n', exitCode: 0 }) }),
    ]);
  });

  it('preserves native code-mode input without relabeling an app-server call as terminal control', () => {
    const input = 'const r = await tools.exec_command({cmd:"pwd"}); text(r);';
    expect(projectCodexAppServerToolEventsFromNotification({ method: 'rawResponseItem/completed', notificationParams: {
      item: { type: 'custom_tool_call', call_id: 'call-code-mode', name: 'exec', input },
    } })).toEqual([{ type: 'tool-call', callId: 'call-code-mode', name: 'exec', input, sidechainId: null }]);
  });
    it('restores exact SDK MCP wire keys after native key sanitization and collision suffixing', () => {
        const mcpServerKeys = new Map([['happier', 'happier'], ['first__team', 'happier__first_team'], ['first_team', 'happier__first_team_2']]);
        for (const [wireKey, nativeKey] of mcpServerKeys) {
            const events = projectCodexAppServerToolEventsFromNotification({ method: 'item/started', mcpServerKeys,
                notificationParams: { item: { id: nativeKey, type: 'mcpToolCall', server: nativeKey, tool: 'tool__with__segments', arguments: {} } } });
            expect(events[0]).toMatchObject({ name: `mcp__${wireKey}__tool__with__segments` });
        }
    });
  it('projects the assigned bridge and a personal lookalike from native function namespaces', () => {
    const mcpServerKeys = new Map([['happier', 'happier_2'], ['team', 'happier__team']]);
    const project = (method: string, server: string, name: string) =>
      projectCodexAppServerToolEventsFromNotification({ method, mcpServerKeys, notificationParams: {
        item: { type: 'function_call', call_id: 'tool', namespace: `mcp__${server}`, name, arguments: '{}' },
      } });
    expect(project('item/started', 'happier_2', 'session_compact')).toMatchObject([
      { type: 'tool-call', name: 'mcp__happier__session_compact' },
    ]);
    expect(project('rawResponseItem/completed', 'happier', 'team__change_title')).toMatchObject([
      { type: 'tool-call', name: 'mcp__codex-happier__team__change_title' },
    ]);
    expect(project('rawResponseItem/completed', 'happier__x', 'tool')).toMatchObject([
      { type: 'tool-call', name: 'mcp__codex-happier__x__tool' },
    ]);
  });
  it('projects app-server command executions while preserving command context', () => {
    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/started',
      notificationParams: {
        item: {
          id: 'cmd_1',
          type: 'commandExecution',
          command: 'pwd',
          cwd: '/repo',
        },
      },
    })).toEqual([
      {
        type: 'tool-call',
        callId: 'cmd_1',
        name: 'Bash',
        input: {
          cmd: 'pwd',
          cwd: '/repo',
        },
        sidechainId: null,
      },
    ]);

    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/completed',
      notificationParams: {
        item: {
          id: 'cmd_1',
          type: 'commandExecution',
          command: 'pwd',
          cwd: '/repo',
          stdout: '/repo\n',
          exitCode: 0,
        },
      },
    })).toEqual([
      {
        type: 'tool-call',
        callId: 'cmd_1',
        name: 'Bash',
        input: {
          cmd: 'pwd',
          cwd: '/repo',
        },
        sidechainId: null,
      },
      {
        type: 'tool-result',
        callId: 'cmd_1',
        output: {
          id: 'cmd_1',
          type: 'commandExecution',
          command: 'pwd',
          cwd: '/repo',
          stdout: '/repo\n',
          exitCode: 0,
        },
        sidechainId: null,
        isError: false,
      },
    ]);
  });

  it('projects app-server MCP tool calls and results as canonical runtime tool events', () => {
    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/started',
      notificationParams: {
        item: {
          id: 'tool_1',
          type: 'mcpToolCall',
          server: 'playwright',
          tool: 'browser_navigate',
          arguments: { url: 'https://example.com' },
        },
      },
    })).toEqual([
      {
        type: 'tool-call',
        callId: 'tool_1',
        name: 'mcp__playwright__browser_navigate',
        input: { url: 'https://example.com' },
        sidechainId: null,
      },
    ]);

    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/started',
      notificationParams: {
        item: {
          id: 'title_1',
          type: 'mcpToolCall',
          server: 'happier__happier',
          tool: 'change_title',
          arguments: { title: 'Normalized title' },
        },
      },
    })).toEqual([
      {
        type: 'tool-call',
        callId: 'title_1',
        name: 'mcp__happier__change_title',
        input: { title: 'Normalized title' },
        sidechainId: null,
      },
    ]);

    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/completed',
      notificationParams: {
        item: {
          id: 'tool_1',
          type: 'mcpToolCall',
          result: { Ok: { status: 'ok' } },
        },
      },
    })).toEqual([
      {
        type: 'tool-result',
        callId: 'tool_1',
        output: { status: 'ok' },
        sidechainId: null,
      },
    ]);

    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/completed',
      notificationParams: {
        item: {
          id: 'title_1',
          type: 'mcpToolCall',
          result: { output: { title: 'Normalized title' } },
        },
      },
    })).toEqual([
      {
        type: 'tool-result',
        callId: 'title_1',
        output: { title: 'Normalized title' },
        sidechainId: null,
      },
    ]);
  });

  it('projects app-server namespaced MCP tool calls through the rollout MCP name rules', () => {
    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/started',
      notificationParams: {
        item: {
          id: 'tool_namespace_1',
          type: 'mcpToolCall',
          namespace: 'mcp__node_repl',
          name: 'js',
          arguments: { code: 'nodeRepl.write(1)' },
        },
      },
    })).toEqual([
      {
        type: 'tool-call',
        callId: 'tool_namespace_1',
        name: 'mcp__node_repl__js',
        input: { code: 'nodeRepl.write(1)' },
        sidechainId: null,
      },
    ]);
  });

  it('projects injected Happier MCP server names through the shared rollout MCP name rules', () => {
    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/started',
      notificationParams: {
        item: {
          id: 'tool_happier_context7_1',
          type: 'mcpToolCall',
          server: 'happier__context7',
          tool: 'resolve-library-id',
          arguments: { libraryName: 'react' },
        },
      },
    })).toEqual([
      {
        type: 'tool-call',
        callId: 'tool_happier_context7_1',
        name: 'mcp__happier__context7__resolve-library-id',
        input: { libraryName: 'react' },
        sidechainId: null,
      },
    ]);
  });

  it('projects app-server file changes as canonical patch tool events', () => {
    const changes = [
      {
        path: 'src/file.ts',
        kind: { type: 'update', move_path: null },
        diff: '@@ -1 +1,2 @@\n-old line\n+old line\n+new line\n',
      },
    ];

    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/started',
      notificationParams: {
        item: {
          id: 'patch_1',
          type: 'fileChange',
          auto_approved: true,
          changes,
        },
      },
    })).toEqual([
      {
        type: 'tool-call',
        callId: 'patch_1',
        name: 'Patch',
        input: {
          auto_approved: true,
          changes,
        },
        sidechainId: null,
      },
    ]);

    expect(projectCodexAppServerToolEventsFromNotification({
      method: 'item/completed',
      notificationParams: {
        item: {
          id: 'patch_1',
          type: 'fileChange',
          stdout: 'patched',
          success: true,
        },
      },
    })).toEqual([
      {
        type: 'tool-result',
        callId: 'patch_1',
        output: {
          stdout: 'patched',
          success: true,
        },
        sidechainId: null,
      },
    ]);
  });

  it('pre-inverts mcpServerKeys once across repeated mcp__* notifications without JSON.stringify keys', () => {
    const mcpServerKeys = new Map([
      ['happier', 'happier'],
      ['docs', 'happier__docs'],
    ]);
    const iterSpy = vi.spyOn(mcpServerKeys, Symbol.iterator);
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const projector = createCodexAppServerToolEventProjector({ mcpServerKeys });
      for (let i = 0; i < 5; i += 1) {
        const started = projector.project({
          method: 'item/started',
          scopeId: 'turn-1',
          mcpServerKeys,
          notificationParams: {
            item: { id: `mcp-${i}`, type: 'mcpToolCall', server: 'happier__docs', tool: 'read', arguments: {} },
          },
        });
        expect(started).toMatchObject([{ type: 'tool-call', callId: `mcp-${i}`, name: 'mcp__docs__read' }]);
        const completed = projector.project({
          method: 'item/completed',
          scopeId: 'turn-1',
          mcpServerKeys,
          notificationParams: {
            item: { id: `mcp-${i}`, type: 'mcpToolCall', server: 'happier__docs', tool: 'read', result: { Ok: 'ok' } },
          },
        });
        expect(completed).toMatchObject([{ type: 'tool-result', callId: `mcp-${i}`, output: 'ok' }]);
      }
      projector.project({ method: 'turn/completed', scopeId: 'turn-1', notificationParams: {} });

      expect(iterSpy).toHaveBeenCalledTimes(1);
      expect(stringifySpy).not.toHaveBeenCalled();
    } finally {
      iterSpy.mockRestore();
      stringifySpy.mockRestore();
    }
  });

  it('retires settled turn deduplication state while preserving late results for unfinished calls only', () => {
    const projector = createCodexAppServerToolEventProjector();

    // Settled call in turn-1: duplicate late completion must not re-emit.
    expect(projector.project({
      method: 'item/started',
      scopeId: 'turn-1',
      notificationParams: { item: { id: 'done-1', type: 'commandExecution', command: 'pwd' } },
    })).toHaveLength(1);
    expect(projector.project({
      method: 'item/completed',
      scopeId: 'turn-1',
      notificationParams: { item: { id: 'done-1', type: 'commandExecution', command: 'pwd', exitCode: 0 } },
    })).toHaveLength(1);
    expect(projector.project({ method: 'turn/completed', scopeId: 'turn-1', notificationParams: {} })).toEqual([]);
    expect(projector.project({
      method: 'item/completed',
      scopeId: 'turn-1',
      lateResultOnly: true,
      notificationParams: { item: { id: 'done-1', type: 'commandExecution', command: 'pwd', exitCode: 0 } },
    })).toEqual([]);

    // Unfinished child call inside a script when turn-2 interrupts: late result emits once with script sidechainId.
    expect(projector.project({
      method: 'rawResponseItem/completed',
      scopeId: 'turn-2',
      notificationParams: { item: { type: 'custom_tool_call', call_id: 'exec-1', name: 'exec', input: 'const a = await tools.exec_command({cmd:"pwd"}); text(a);' } },
    })).toEqual([]);
    expect(projector.project({
      method: 'item/started',
      scopeId: 'turn-2',
      notificationParams: { item: { id: 'late-child', type: 'commandExecution', command: 'pwd' } },
    })).toMatchObject([
      { type: 'tool-call', callId: 'exec-1', name: 'Script' },
      { type: 'tool-call', callId: 'late-child', name: 'Bash', sidechainId: 'exec-1' },
    ]);
    expect(projector.project({ method: 'turn/interrupted', scopeId: 'turn-2', notificationParams: {} })).toEqual([]);
    expect(projector.project({
      method: 'item/completed',
      scopeId: 'turn-2',
      lateResultOnly: true,
      notificationParams: { item: { id: 'late-child', type: 'commandExecution', command: 'pwd', exitCode: 0 } },
    })).toMatchObject([{ type: 'tool-result', callId: 'late-child', sidechainId: 'exec-1' }]);
    // Second duplicate late completion must not re-emit.
    expect(projector.project({
      method: 'item/completed',
      scopeId: 'turn-2',
      lateResultOnly: true,
      notificationParams: { item: { id: 'late-child', type: 'commandExecution', command: 'pwd', exitCode: 0 } },
    })).toEqual([]);
  });
});
