import { describe, expect, it } from 'vitest';

import type { NormalizedMessage } from "../raw/index.js";
import { createReducer, reducer } from "./reducer.js";

const AGENT_TOOL_USE_ID = 'toolu_01HuJR8jRr2sKnGNb1T4ReD4';

function agentToolCall(): NormalizedMessage {
  return {
    id: 'msg-agent-tool-call',
    localId: null,
    createdAt: 1_000,
    role: 'agent',
    isSidechain: false,
    content: [{
      type: 'tool-call',
      id: AGENT_TOOL_USE_ID,
      name: 'Agent',
      input: { description: 'Fix fork identity and UI gaps', subagent_type: 'general-purpose' },
      description: null,
      uuid: 'uuid-agent-tool-call',
      parentUUID: null,
    }],
  } as unknown as NormalizedMessage;
}

function toolResult(params: Readonly<{ id: string; createdAt: number; content: unknown }>): NormalizedMessage {
  return {
    id: params.id,
    localId: null,
    createdAt: params.createdAt,
    role: 'agent',
    isSidechain: false,
    content: [{
      type: 'tool-result',
      tool_use_id: AGENT_TOOL_USE_ID,
      content: params.content,
      is_error: false,
      uuid: `uuid-${params.id}`,
      parentUUID: null,
    }],
  } as unknown as NormalizedMessage;
}

// The ordinary Claude transcript envelope: `sync/typesRaw/normalize.ts` JSON-encodes the raw
// `toolUseResult`, so the acknowledgement reaches the reducer as a string.
const ASYNC_LAUNCH_ACKNOWLEDGEMENT = JSON.stringify({
  isAsync: true,
  status: 'async_launched',
  agentId: 'aec7336148831a599',
  description: 'Fix fork identity and UI gaps',
  outputFile: '/tmp/tasks/aec7336148831a599.output',
});

function readAgentTool(state: ReturnType<typeof createReducer>) {
  const messageId = state.toolIdToMessageId.get(AGENT_TOOL_USE_ID);
  return messageId ? state.messages.get(messageId)?.tool ?? null : null;
}

describe('transcript reducer — async agent launch acknowledgement', () => {
  it('keeps the agent running until its actual result', () => {
    const state = createReducer();

    reducer(state, [agentToolCall()]);
    reducer(state, [toolResult({
      id: 'msg-async-launch',
      createdAt: 1_003,
      content: ASYNC_LAUNCH_ACKNOWLEDGEMENT,
    })]);
    expect(readAgentTool(state)).toMatchObject({ state: 'running', completedAt: null });

    const update = reducer(state, [toolResult({
      id: 'msg-task-notification',
      createdAt: 5_000_000,
      content: 'All six findings closed at one owner each.',
    })]);

    expect(readAgentTool(state)?.result).toBe('All six findings closed at one owner each.');
    expect(readAgentTool(state)?.state).toBe('completed');
    expect(readAgentTool(state)?.completedAt).toBe(5_000_000);
    expect(update.messages.some((message) => message.kind === 'tool-call')).toBe(true);
  });

  it('does not let a late runtime acknowledgement replace the actual result', () => {
    const state = createReducer();

    reducer(state, [agentToolCall()]);
    reducer(state, [toolResult({
      id: 'msg-async-launch',
      createdAt: 1_003,
      content: ASYNC_LAUNCH_ACKNOWLEDGEMENT,
    })]);
    reducer(state, [toolResult({
      id: 'msg-task-notification',
      createdAt: 5_000,
      content: 'Findings from the agent.',
    })]);
    reducer(state, [{
      ...toolResult({
        id: 'msg-async-launch-replay',
        createdAt: 9_999,
        content: ASYNC_LAUNCH_ACKNOWLEDGEMENT,
      }),
      meta: { source: 'runtime', runtimeEventKind: 'tool-result' },
    }]);

    expect(readAgentTool(state)).toMatchObject({
      state: 'completed', completedAt: 5_000, result: 'Findings from the agent.',
    });
  });

});
