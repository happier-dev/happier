import claude from './recordings/claude-background.conversation.json';
import codex from './recordings/codex-approval.conversation.json';
import droid from './recordings/droid-approval.conversation.json';
import type { SimulatedVendor } from './types';

// Muse MSP mcp.json: item/started → item/completed → turn/completed.
const museTool = { kind: 'toolCall', itemId: 'item_true', callId: 'call_true', tool: 'mcp__probe__pebble', args: '{}' };

// OpenCode 1.19.6 used two assistant records, both parented to the admitted user.
const openCodePart = (messageID: string, part: object) => ({
  type: 'message.part.updated', properties: { part: { id: '$id', sessionID: '$conversation', messageID, ...part } },
});
const openCodeAssistant = (id: string, finish?: string) => ({
  type: 'message.updated', properties: { info: {
    id, sessionID: '$conversation', role: 'assistant', parentID: '$user', mode: 'build',
    time: { created: id === '$assistant' ? 1 : 2, ...(finish ? { completed: 3 } : {}) },
    ...(finish ? { finish } : {}),
  } },
});
const openCode = [
  openCodePart('$assistant', { type: 'step-start' }),
  openCodePart('$assistant', { type: 'tool', callID: 'call_true', tool: 'bash',
    state: { status: 'completed', input: { command: 'true' }, output: '', time: { start: 1, end: 2 } } }),
  openCodePart('$assistant', { type: 'step-finish', reason: 'tool-calls' }),
  openCodeAssistant('$assistant', 'tool-calls'),
  openCodeAssistant('msg_e48_final'),
  openCodePart('msg_e48_final', { type: 'step-start' }),
  openCodePart('msg_e48_final', { type: 'step-finish', reason: 'stop' }),
  openCodeAssistant('msg_e48_final', 'stop'),
  { type: 'session.status', properties: { sessionID: '$conversation', status: { type: 'idle' } } },
  { type: 'session.idle', properties: { sessionID: '$conversation' } },
];

// Pi 1.11.0 RPC, captured while running a custom tool that calls /bin/true.
const pi = (terminate: boolean) => {
  const toolCallId = 'call_true';
  const toolName = 'finish_true';
  const content = [{ type: 'text', text: 'Process exited 0' }];
  const message = { role: 'assistant', stopReason: 'toolUse', content: [
    { type: 'toolCall', id: toolCallId, name: toolName, arguments: {} },
  ] };
  const toolResult = { role: 'toolResult', toolCallId, toolName, content, isError: false };
  return [
    { type: 'message_start', message },
    { type: 'message_end', message },
    { type: 'tool_execution_start', toolCallId, toolName, args: {} },
    { type: 'tool_execution_end', toolCallId, toolName, isError: false, result: { content, ...(terminate ? { terminate } : {}) } },
    { type: 'turn_end', message, toolResults: [toolResult] },
    ...(terminate ? [] : [{ type: 'turn_end', message: { role: 'assistant', stopReason: 'stop', content: [] }, toolResults: [] }]),
    { type: 'agent_end', messages: terminate ? [message, toolResult] : [message, toolResult, { role: 'assistant', stopReason: 'stop', content: [] }], willRetry: false },
  ];
};

const acpToolFrames = [...droid.steps[0]!.frames, ...droid.steps[1]!.frames].filter(frame =>
  frame.method === 'session/update' && (frame.params?.update?.sessionUpdate === 'tool_call'
    || frame.params?.update?.sessionUpdate === 'tool_call_update'));

export async function playToolThenNoLastWord(agent: string, vendor: SimulatedVendor): Promise<void> {
  const replay = vendor.replay?.bind(vendor);
  if (!replay) throw new Error(`Missing vendor replay for ${agent}`);
  switch (agent) {
    case 'OpenCode': return replay(openCode);
    case 'Pi': return replay(pi(true));
    case 'Muse': return replay([
      { method: 'item/started', params: { item: { ...museTool, revision: 1, status: 'inProgress' } } },
      { method: 'item/completed', params: { item: { ...museTool, revision: 2, status: 'completed', visibleOutput: 'PEBBLE' } } },
      { method: 'turn/completed', params: { terminal: 'completed' } },
    ]);
    case 'Codex': return replay([...codex.steps[0]!.frames, ...codex.steps[1]!.frames].filter(frame =>
      (frame.method === 'item/started' || frame.method === 'item/completed') && frame.params?.item?.type === 'commandExecution'
        || frame.method === 'turn/completed'));
    case 'Claude': return replay([
      ...claude.steps[0]!.frames.filter(frame =>
        (frame.type === 'assistant' && frame.message?.content?.some(block => block.type === 'tool_use'))
        || (frame.type === 'user' && frame.message?.content?.some(block => block.type === 'tool_result'))),
      { type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: false,
        api_error_status: null, stop_reason: 'end_turn', terminal_reason: 'completed', result: '' },
    ]);
    default: {
      if (vendor.acp) return replay([...acpToolFrames, { result: { stopReason: 'end_turn' } }]);
      throw new Error(`Missing tool-only ending for ${agent}`);
    }
  }
}

export async function playMissingAnswerControl(agent: 'OpenCode' | 'Pi', vendor: SimulatedVendor): Promise<void> {
  if (agent === 'OpenCode') await vendor.replay!(openCode.slice(4));
  else await vendor.replay!(pi(false));
}
