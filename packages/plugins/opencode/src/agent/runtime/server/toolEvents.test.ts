import { describe, expect, it } from 'vitest';
import { createHappierMcpToolNamingResolver } from '../../../../../../../apps/cli/src/mcp/runtime/projectMcpToolNames';
import { readHappierActionToolResultCandidates } from '../../../../../../protocol/src/actions/happierActionToolResult.js';
import { projectOpenCodeExternalSessionMessage } from '../../surfaces/sessions/external/messages.js';
import { buildOpenCodeSessionMcpProjection } from './mcpRegistration.js';
import { normalizeOpenCodeV2Message } from './openCodeV2Wire.js';
import { createOpenCodeServerRuntimeState, readOpenCodeToolPart } from './state.js';
import { buildOpenCodeToolResultOutput, publishOpenCodeToolPartRuntimeEvents } from './toolEvents.js';
import type { OpenCodeRuntimeEvent } from './runtimeEvents.js';

async function fixture() {
  const original = 'plugin_' + 'long_name_'.repeat(9);
  let waiting: Promise<void> | undefined;
  const resolve = createHappierMcpToolNamingResolver({ command: '/fixture' }, async () => {
    await waiting;
    return ['change_title', original];
  });
  const naming = (await resolve({ serverName: 'happier', toolNameMaxLength: 40 }))!;
  const mcpProjection = buildOpenCodeSessionMcpProjection('session-a', { happier: { command: '/fixture' } }, resolve, naming.aliasPrefix);
  const server = mcpProjection.registrations[0]!.projectedName;
  const part = readOpenCodeToolPart({ type: 'tool', sessionID: 'native-session', callID: 'call-1', messageID: 'message-1',
    tool: `${server}_${naming.tools[1]!.projectedName}`, state: { status: 'completed', input: {}, output: 'ok' } })!;
  const state = createOpenCodeServerRuntimeState();
  state.activeTurnId = 'turn-1'; state.turnInFlight = true;
  const events: OpenCodeRuntimeEvent[] = [];
  const args = { part, state, mcpProjection, scope: { kind: 'session' as const, sessionId: 'session-a' },
    publishRuntimeEvent: (event: OpenCodeRuntimeEvent) => events.push(event) };
  return { args, events, server, original, defer: () => {
    let resume!: () => void; waiting = new Promise<void>(resolve => { resume = resolve; }); return resume;
  } };
}

describe('OpenCode tool-event identity publication', () => {
  it.each(['v1', 'v2'] as const)('keeps the first-party Action operand and typed filing receipt from %s tool observations', async (dialect) => {
    const f = await fixture();
    const tool = `${f.server}_action_execute`;
    const operand = { actionId: 'session.folder.set', input: { sessionIds: ['session-last'], folderId: 'hotfixes' } };
    const receipt = { results: [{ sessionId: 'session-last', ok: true, folderId: 'hotfixes', previousFolderId: null }] };
    const output = JSON.stringify(receipt);
    const metadata = { truncated: false };
    // The live transcript (seq 18/19) kept the empty call and the JSON result with this metadata.
    const publishPart = async (state: Record<string, unknown>, v2State: Record<string, unknown>) => {
      const { sessionID, messageID, callID } = f.args.part;
      const rawPart = dialect === 'v1'
        ? { type: 'tool', sessionID, messageID, callID, tool, state }
        : normalizeOpenCodeV2Message({ sessionId: sessionID, precedingUserMessageId: null,
          raw: { id: messageID, type: 'assistant', content: [{ type: 'tool', id: callID, name: tool, state: v2State }] },
        })?.parts[0];
      const part = readOpenCodeToolPart(rawPart);
      if (!part) throw new Error('Expected an OpenCode tool part');
      await publishOpenCodeToolPartRuntimeEvents({ ...f.args, part });
    };
    await publishPart({ status: 'pending', input: {}, raw: '' }, { status: 'streaming', input: '{"actionId":"session.' });
    if (dialect === 'v1') await publishPart({ status: 'running', input: operand }, {});
    await publishPart({ status: 'completed', input: operand, output, metadata },
      { status: 'completed', input: operand, content: [{ type: 'text', text: output }], metadata });

    expect.soft(f.events).toMatchObject([
      { kind: 'tool-call', toolName: 'mcp__happier__action_execute', toolInput: operand },
      { kind: 'tool-result', output: { metadata } },
    ]);
    const result = f.events[1];
    if (result?.kind !== 'tool-result') throw new Error('Expected the OpenCode tool result');
    expect(readHappierActionToolResultCandidates(result.output, operand)).toContainEqual(receipt);
  });

  it.each([
    {
      dialect: 'v1',
      errorText: '{"errorCode":"not_authenticated","error":"not_authenticated","requestId":"3fbe100d-4e9e-4abb-b052-8989fa4d02a3"}',
      input: '{"limit":10,"includeRows":true}',
    },
    {
      dialect: 'v2',
      errorText: '{"errorCode":"invalid_parameters","error":"invalid_parameters","requestId":"7995f88b-64ab-47c3-98c2-464eca01be61","details":{"issues":[{"code":"custom","path":["limit"],"message":"Invalid input"}]}}',
      input: '{"query":{"v":1,"storage":"active","includeInactive":true,"scope":"all_accessible","attention":"any","audiences":{"include":[],"exclude":[]},"tagIds":{"include":[],"exclude":[]}},"limit":20}',
    },
  ])('preserves the native typed Action refusal in live and external $dialect history', async ({ dialect, errorText, input }) => {
    const f = await fixture();
    const operand = { actionId: 'session.list', input };
    const { sessionID, messageID, callID } = f.args.part;
    const tool = 'happier_action_execute';
    const nativeError = { type: 'tool.execution', message: errorText };
    const message = dialect === 'v1'
      ? { info: { id: messageID, role: 'assistant', sessionID, parentID: 'native-user', time: { created: 1 } },
          parts: [{ type: 'tool', sessionID, messageID, callID, tool,
            state: { error: errorText, input: operand, status: 'error', time: { start: 1, end: 2 } } }] }
      : normalizeOpenCodeV2Message({ sessionId: sessionID, precedingUserMessageId: 'native-user',
          raw: { id: messageID, type: 'assistant', time: { created: 1 }, content: [{ type: 'tool', id: callID, name: tool,
            state: { status: 'error', input: operand, error: nativeError } }] },
        });
    // The V2 live event adapter supplies the structured error inside the observed output.
    const livePart = dialect === 'v1' ? message?.parts[0] : {
      type: 'tool', sessionID, messageID, callID, tool,
      state: { status: 'error', input: operand, output: { error: nativeError } },
    };
    const part = readOpenCodeToolPart(livePart);
    if (!part || !message) throw new Error('Expected the native OpenCode refusal');
    await publishOpenCodeToolPartRuntimeEvents({ ...f.args, part: { ...part, tool: `${f.server}_action_execute` } });

    const output = { content: [{ type: 'text', text: errorText }] };
    expect.soft(f.events).toMatchObject([
      { kind: 'tool-call', toolName: 'mcp__happier__action_execute', toolInput: operand },
      { kind: 'tool-result', isError: true, output },
    ]);
    const result = f.events[1];
    if (result?.kind !== 'tool-result') throw new Error('Expected the native refusal result');
    expect.soft(readHappierActionToolResultCandidates(result.output, operand)).toContainEqual(JSON.parse(errorText));

    const external = projectOpenCodeExternalSessionMessage(message, sessionID);
    expect(external.items.map(item => item.raw)).toContainEqual(expect.objectContaining({
      content: expect.objectContaining({ data: expect.objectContaining({ type: 'tool-result', isError: true, output }) }),
    }));
  });

  it('does not republish untyped OpenCode error text or a foreign tool error as an Action result', () => {
    const part = { sessionID: 'native-session', callID: 'call-1' };
    expect(buildOpenCodeToolResultOutput({ ...part, tool: 'happier_action_execute',
      state: { status: 'error', error: 'Native transport failed' } })).toEqual({});
    expect(buildOpenCodeToolResultOutput({ ...part, tool: 'another_action_execute',
      state: { status: 'error', error: '{"errorCode":"foreign_error","error":"foreign_error"}' } })).toEqual({});
  });

  it('publishes one canonical call then result when live and history observations overlap alias resolution', async () => {
    const f = await fixture(); const resume = f.defer();
    const live = publishOpenCodeToolPartRuntimeEvents(f.args);
    const history = publishOpenCodeToolPartRuntimeEvents(f.args);
    resume(); await Promise.all([live, history]);
    expect(f.events.map(event => event.kind)).toEqual(['tool-call', 'tool-result']);
    expect(f.events[0]).toMatchObject({ kind: 'tool-call', turnId: 'turn-1', toolName: `mcp__happier__${f.original}` });
  });

  it('does not publish or claim a previous turn after its alias resolution settles in a newer turn', async () => {
    const f = await fixture(); const resume = f.defer();
    const pending = publishOpenCodeToolPartRuntimeEvents(f.args);
    f.args.state.activeTurnId = 'turn-2';
    f.args.state.currentTurnPublishedToolCallKeys.clear();
    f.args.state.currentTurnPublishedToolCallKeys.add('new-turn-call');
    resume(); await pending;
    expect(f.events).toEqual([]);
    expect([...f.args.state.currentTurnPublishedToolCallKeys]).toEqual(['new-turn-call']);
    expect(f.args.state.currentTurnPublishedToolResultKeys.size).toBe(0);
  });

  it('publishes an ordinary name before yielding, keeping the existing atomic event path', async () => {
    const f = await fixture(); f.defer();
    const pending = publishOpenCodeToolPartRuntimeEvents({ ...f.args,
      part: { ...f.args.part, tool: `${f.server}_change_title`, state: { status: 'running', input: {} } } });
    expect(f.events).toMatchObject([{
      kind: 'tool-call', toolName: 'mcp__happier__change_title',
      toolCallId: 'call-1', turnId: 'turn-1', sessionId: 'session-a',
    }]);
    await pending;
  });
});
