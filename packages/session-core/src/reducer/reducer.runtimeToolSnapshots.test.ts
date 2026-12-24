import { describe, expect, it } from 'vitest';

import { RawRecordSchema, normalizeRawMessage, type NormalizedMessage } from "../raw/index.js";
import { createReducer, projectSidechainMessages, reducer } from "./index.js";

function toolMessage(params: Readonly<{
  id: string;
  input: Record<string, unknown>;
  runtimeEventKind?: 'tool-progress' | 'tool-call';
  fullSnapshot?: boolean;
}>): NormalizedMessage {
  return {
    id: params.id,
    seq: params.id === 'progress' ? 0 : 1,
    localId: 'acp-call-v1:one-card',
    createdAt: params.id === 'progress' ? 1_000 : 1_100,
    role: 'agent',
    content: [{
      type: 'tool-call',
      id: 'call-1',
      name: 'Read',
      input: params.input,
      description: null,
      uuid: `uuid-${params.id}`,
      parentUUID: null,
    }],
    isSidechain: false,
    ...(params.runtimeEventKind
      ? { meta: {
          source: 'runtime',
          runtimeEventKind: params.runtimeEventKind,
          runtimeTurnId: 'turn-1',
          ...(params.fullSnapshot === false ? {} : { runtimeToolSnapshotV1: { v: 1, mode: 'full' } }),
        } }
      : {}),
  };
}

describe('reducer runtime tool snapshots', () => {
  const liveOutput = (text: string) => ({ command: 'build', _acp: { status: 'running', content: [{ type: 'text', text }] } });

  it('keeps the start time of a running command while its output grows, and its result once it ended', () => {
    const state = createReducer();
    const command = (id: string, createdAt: number, text: string) => ({
      ...toolMessage({ id, runtimeEventKind: 'tool-progress', input: liveOutput(text) }), createdAt });
    reducer(state, [command('live', 1_000, 'one')], null);
    const running = reducer(state, [command('live', 9_000, 'one two')], null).messages[0];
    if (running?.kind !== 'tool-call') throw new Error('expected the running command');
    expect(running.tool.startedAt).toBe(1_000);
    expect(running.tool.input).toEqual(liveOutput('one two'));

    reducer(state, [{ id: 'result', seq: 2, localId: 'result', createdAt: 9_100, role: 'agent', isSidechain: false,
      content: [{ type: 'tool-result', tool_use_id: 'call-1', content: { stdout: 'all' }, is_error: false, uuid: 'r', parentUUID: null,
        permissions: { date: 9_100, result: 'approved' } }] }], null);
    reducer(state, [command('live', 9_200, 'late')], null);
    const card = state.messages.get(state.toolIdToMessageId.get('call-1')!);
    expect(card?.tool).toMatchObject({ state: 'completed', result: { stdout: 'all' } });
  });

  it('adds what a corrected row reports to the open card and keeps a finished tool finished', () => {
    const state = createReducer();
    const row = toolMessage({ id: 'row', input: { threadId: 'child' } });
    const corrected = (input: Record<string, unknown>) => ({ ...toolMessage({ id: 'row', input }), isAuthoritativeUpdate: true as const });
    reducer(state, [row], null);
    reducer(state, [{ ...row, ...toolMessage({ id: 'row', input: { threadId: 'child', model: 'replayed' } }) }], null);
    const card = () => state.messages.get(state.toolIdToMessageId.get('call-1')!)?.tool;
    expect(card()?.input).toEqual({ threadId: 'child' });
    const update = reducer(state, [corrected({ threadId: 'child', model: 'own' })], null);
    expect(update.messages).toMatchObject([{ kind: 'tool-call', tool: { state: 'running', input: { threadId: 'child', model: 'own' } } }]);

    reducer(state, [{ id: 'result', seq: 2, localId: 'result', createdAt: 9_100, role: 'agent', isSidechain: false,
      content: [{ type: 'tool-result', tool_use_id: 'call-1', content: { stdout: 'all' }, is_error: false, uuid: 'r', parentUUID: null,
        permissions: { date: 9_100, result: 'approved' } }] }], null);
    reducer(state, [corrected({ threadId: 'child', model: 'newer' })], null);
    expect(card()).toMatchObject({ state: 'completed', result: { stdout: 'all' }, input: { model: 'newer' } });
  });

  it('adds what a corrected row reports to a card inside a child transcript', () => {
    const state = createReducer();
    const row = (input: Record<string, unknown>) => ({ ...toolMessage({ id: 'row', input }), isSidechain: true, sidechainId: 'parent-card' });
    reducer(state, [row({ threadId: 'child' })], null);
    reducer(state, [{ ...row({ threadId: 'child', model: 'own' }), isAuthoritativeUpdate: true }], null);
    expect(state.sidechains.get('parent-card')?.map((message) => message.tool?.input)).toEqual([{ threadId: 'child', model: 'own' }]);
  });

  it('publishes every output update of a command as it arrives on the wire', () => {
    const state = createReducer();
    reducer(state, [toolMessage({ id: 'stored-row', input: { command: 'build' } })], null);
    const outputs = ['one', 'one two', 'one two three'];
    const shown = outputs.map((text) => {
      const record = RawRecordSchema.parse({
        role: 'agent',
        content: { type: 'acp', provider: 'codex', data: { type: 'tool-call', callId: 'call-1', id: 'acp-call-v1:one-card', name: 'Bash', input: liveOutput(text) } },
        meta: { source: 'runtime', runtimeEventKind: 'tool-progress', runtimeTurnId: 'turn-1', runtimeToolSnapshotV1: { v: 1, mode: 'full' } },
      });
      const message = normalizeRawMessage('acp-call-v1:one-card', 'acp-call-v1:one-card', 1_000, record);
      if (!message) throw new Error('expected a readable update');
      return reducer(state, [message], null).messages.map((row) => row.kind === 'tool-call' ? row.tool.input : null);
    });
    expect(shown).toMatchObject(outputs.map((text) => [liveOutput(text)]));
  });

  it.each(['call first', 'output first'] as const)('grows the output of one command inside a Run (%s)', (order) => {
    const state = createReducer();
    const child = (message: NormalizedMessage): NormalizedMessage => ({ ...message, isSidechain: true, sidechainId: 'run-1' });
    const call = child({ ...toolMessage({ id: 'row', input: { command: 'build' } }), seq: 4 });
    const live = (text: string) => {
      const { seq: _seq, ...message } = toolMessage({ id: 'live', runtimeEventKind: 'tool-progress', input: liveOutput(text) });
      return child(message);
    };
    for (const message of order === 'call first' ? [call, live('one'), live('one two')] : [live('one'), call, live('one two')]) {
      reducer(state, [message], null);
    }
    const rows = projectSidechainMessages(state, 'run-1');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'tool-call', seq: 4, tool: { state: 'running', input: liveOutput('one two') } });
  });

  it('replaces prior runtime progress input with the full terminal snapshot so explicit clears stay cleared', () => {
    const state = createReducer();
    reducer(state, [toolMessage({
      id: 'progress',
      runtimeEventKind: 'tool-progress',
      input: {
        path: 'README.md',
        locations: [{ path: 'README.md', line: 2 }],
        _acp: {
          title: 'Read README',
          kind: 'read',
          status: 'running',
          content: [{ type: 'text', text: 'reading' }],
          locations: [{ path: 'README.md', line: 2 }],
        },
      },
    })], null);

    const result = reducer(state, [toolMessage({
      id: 'terminal',
      runtimeEventKind: 'tool-call',
      input: {
        path: 'README.md',
        locations: [],
        _acp: {
          title: null,
          kind: null,
          status: 'completed',
          content: null,
          locations: null,
        },
      },
    })], null);

    const tool = result.messages.find((message) => message.kind === 'tool-call');
    expect(tool?.seq).toBe(1);
    expect(tool?.tool.state).toBe('completed');
    expect(tool?.tool.completedAt).toBe(1_100);
    expect(tool?.tool.result).toBeUndefined();
    expect(tool?.tool.input).toEqual({
      path: 'README.md',
      locations: [],
      _acp: {
        title: null,
        kind: null,
        status: 'completed',
        content: null,
        locations: null,
      },
    });
  });

  it('settles a result-less cancelled runtime call without fabricating a tool result', () => {
    const state = createReducer();
    const result = reducer(state, [toolMessage({
      id: 'terminal',
      runtimeEventKind: 'tool-call',
      input: { _acp: { status: 'cancelled' } },
    })], null);

    const tool = result.messages.find((message) => message.kind === 'tool-call');
    expect(tool?.tool.state).toBe('error');
    expect(tool?.tool.completedAt).toBe(1_100);
    expect(tool?.tool.result).toBeUndefined();
  });

  it('retains legacy partial-update merge behavior when no runtime full-snapshot contract is present', () => {
    const state = createReducer();
    reducer(state, [toolMessage({
      id: 'progress',
      runtimeEventKind: 'tool-progress',
      fullSnapshot: false,
      input: {
        path: 'README.md',
        locations: [{ path: 'README.md', line: 2 }],
        _acp: { title: 'Read README', status: 'running' },
      },
    })], null);

    const result = reducer(state, [toolMessage({
      id: 'terminal',
      runtimeEventKind: 'tool-call',
      fullSnapshot: false,
      input: { _acp: { status: 'completed' } },
    })], null);

    const tool = result.messages.find((message) => message.kind === 'tool-call');
    expect(tool?.tool.input).toMatchObject({
      path: 'README.md',
      locations: [{ path: 'README.md', line: 2 }],
      _acp: { title: 'Read README', status: 'completed' },
    });
  });

  it('applies a later result to the same card promoted from runtime progress', () => {
    const state = createReducer();
    const progress = reducer(state, [toolMessage({
      id: 'progress',
      runtimeEventKind: 'tool-progress',
      input: { path: 'README.md', _acp: { status: 'running' } },
    })], null);
    const progressTool = progress.messages.find((message) => message.kind === 'tool-call');

    reducer(state, [toolMessage({
      id: 'terminal',
      runtimeEventKind: 'tool-call',
      input: { path: 'README.md', _acp: { status: 'completed' } },
    })], null);
    reducer(state, [{
      id: 'result',
      seq: 2,
      localId: 'acp-result-v1:one-result',
      createdAt: 1_200,
      role: 'agent',
      content: [{
        type: 'tool-result',
        tool_use_id: 'call-1',
        content: { text: 'done' },
        is_error: false,
        uuid: 'uuid-result',
        parentUUID: null,
      }],
      isSidechain: false,
      meta: { source: 'runtime', runtimeEventKind: 'tool-result', runtimeTurnId: 'turn-1' },
    }], null);

    const completedId = state.toolIdToMessageId.get('call-1');
    const completedTool = completedId ? state.messages.get(completedId) : undefined;
    expect(completedId).toBe(progressTool?.id);
    expect(completedTool?.tool).toBeTruthy();
    if (!completedTool?.tool) throw new Error('expected promoted tool card');
    expect(completedTool.tool.state).toBe('completed');
    expect(completedTool.tool.result).toEqual({ text: 'done' });
    expect(state.toolIdToMessageId.size).toBe(1);

    reducer(state, [{
      id: 'result-revision',
      seq: 2,
      localId: 'acp-result-v1:one-result',
      createdAt: 1_300,
      role: 'agent',
      content: [{
        type: 'tool-result',
        tool_use_id: 'call-1',
        content: { text: 'final', exitCode: 1 },
        is_error: true,
        uuid: 'uuid-result-revision',
        parentUUID: null,
      }],
      isSidechain: false,
      meta: { source: 'runtime', runtimeEventKind: 'tool-result', runtimeTurnId: 'turn-1' },
    }], null);

    expect(completedTool.tool.state).toBe('error');
    expect(completedTool.tool.result).toEqual({ text: 'final', exitCode: 1 });
    expect(completedTool.tool.completedAt).toBe(1_300);
    expect(state.toolIdToMessageId.size).toBe(1);
  });

  it('replaces previously loaded output when the same completed result expires', () => {
    const state = createReducer();
    reducer(state, [toolMessage({ id: 'terminal', input: { command: 'example' } })], null);
    const result = {
      id: 'result', seq: 2, localId: 'result-local', createdAt: 1_200,
      role: 'agent', isSidechain: false,
      content: [{
        type: 'tool-result', tool_use_id: 'call-1', is_error: true,
        uuid: 'result-block', parentUUID: null, content: { stdout: 'fixture', exitCode: 1 },
      }],
      toolOutputAvailability: { status: 'available' },
    } as const;
    const available = reducer(state, [{ ...result, content: [...result.content] }], null)
      .messages.find(message => message.kind === 'tool-call');
    expect(available?.tool).toMatchObject({ toolOutputMessageId: 'result' });
    const expired = {
      ...result,
      content: [{ ...result.content[0], content: { exitCode: 1 } }],
      toolOutputAvailability: { status: 'expired', days: 30 } as const,
    };
    const update = reducer(state, [expired], null);
    const card = update.messages.find(message => message.kind === 'tool-call');
    expect(card?.tool).toMatchObject({
      input: { command: 'example' }, state: 'error', completedAt: 1_200,
      toolOutputAvailability: { status: 'expired', days: 30 },
    });
    expect(card?.tool.result).toEqual({ exitCode: 1 });
    expect(card?.tool).not.toHaveProperty('toolOutputMessageId');
    expect(reducer(state, [expired], null).messages).toEqual([]);

    const fresh = {
      ...result, id: 'fresh-result', seq: 3, localId: 'fresh-result-local', createdAt: 1_300,
      content: [{ ...result.content[0], uuid: 'fresh-result-block', content: { exitCode: 0 }, is_error: false }],
      meta: { source: 'runtime', runtimeEventKind: 'tool-result' },
    } satisfies NormalizedMessage;
    expect(reducer(state, [fresh], null).messages.find(message => message.kind === 'tool-call')?.tool)
      .toMatchObject({ state: 'completed', result: { exitCode: 0 }, toolOutputAvailability: { status: 'available' } });
    expect(reducer(state, [expired], null).messages).toEqual([]);

  });

  it('advances an expanded tool result through a same-row correction with an unchanged shell', () => {
    const state = createReducer();
    reducer(state, [toolMessage({ id: 'terminal', input: { command: 'example' } })], null);
    const result = {
      id: 'result', seq: 2, localId: 'result-local', createdAt: 1_200, rowUpdatedAt: 1_200,
      role: 'agent', isSidechain: false,
      content: [{ type: 'tool-result', tool_use_id: 'call-1', is_error: false,
        uuid: 'result-block', parentUUID: null, content: { exitCode: 0 } }],
      toolOutputAvailability: { status: 'available' },
    } satisfies NormalizedMessage;
    reducer(state, [result], null);
    const correction = { ...result, rowUpdatedAt: 1_201, isAuthoritativeUpdate: true } as const;
    expect(reducer(state, [correction], null).messages.find(message => message.kind === 'tool-call')?.tool)
      .toMatchObject({ toolOutputMessageId: 'result', toolOutputUpdatedAt: 1_201, result: { exitCode: 0 } });
    expect(reducer(state, [correction], null).messages).toEqual([]);
    const inline = { ...correction, rowUpdatedAt: 1_202, toolOutputAvailability: undefined,
      content: [{ ...result.content[0], content: { exitCode: 0, stdout: 'inline correction' } }] };
    const current = reducer(state, [inline], null).messages.find(message => message.kind === 'tool-call')?.tool;
    expect(current?.result).toEqual({ exitCode: 0, stdout: 'inline correction' });
    expect(current).not.toHaveProperty('toolOutputMessageId');
  });

  it('keeps the expired observation when a tool result page precedes its call', () => {
    const state = createReducer();
    const result = {
      id: 'result', seq: 2, localId: 'result-local', createdAt: 1_200,
      role: 'agent', isSidechain: false,
      content: [{
        type: 'tool-result', tool_use_id: 'call-1', is_error: false,
        uuid: 'result-block', parentUUID: null, content: { stdout: 'old body', exitCode: 0 },
      }],
      toolOutputAvailability: { status: 'available' },
    } satisfies NormalizedMessage;
    reducer(state, [result], null);
    reducer(state, [{
      ...result,
      content: [{ ...result.content[0], content: { exitCode: 0 } }],
      toolOutputAvailability: { status: 'expired', days: 30 },
    }], null);
    const card = reducer(state, [toolMessage({ id: 'terminal', input: { command: 'example' } })], null)
      .messages.find(message => message.kind === 'tool-call');
    expect(card?.tool).toMatchObject({ toolOutputAvailability: { status: 'expired', days: 30 }, state: 'completed' });
    expect(card?.tool.result).toEqual({ exitCode: 0 });
  });

  it('continues ignoring duplicate terminal results outside the explicit runtime revision contract', () => {
    const state = createReducer();
    reducer(state, [toolMessage({ id: 'terminal', input: { path: 'README.md' } })], null);

    const resultMessage = (id: string, content: string): NormalizedMessage => ({
      id,
      seq: id === 'first-result' ? 2 : 3,
      localId: null,
      createdAt: id === 'first-result' ? 1_200 : 1_300,
      role: 'agent',
      content: [{
        type: 'tool-result',
        tool_use_id: 'call-1',
        content,
        is_error: false,
        uuid: `uuid-${id}`,
        parentUUID: null,
      }],
      isSidechain: false,
    });

    reducer(state, [resultMessage('first-result', 'first')], null);
    reducer(state, [resultMessage('duplicate-result', 'duplicate')], null);

    const toolId = state.toolIdToMessageId.get('call-1');
    const tool = toolId ? state.messages.get(toolId)?.tool : null;
    expect(tool?.result).toBe('first');
    expect(tool?.completedAt).toBe(1_200);
  });
});
