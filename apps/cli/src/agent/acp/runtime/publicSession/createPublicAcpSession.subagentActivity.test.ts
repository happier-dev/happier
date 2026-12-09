import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HostSessionInteractionRequest, HostSessionInteractionResult } from '@/agent/runtime/state/currentSessionUiTypes';
import { isForegroundTurnRuntimeTranscriptEvent } from '@/agent/runtime/session/events/runtimeTranscriptScope';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

const SUBAGENT_CALL = 'sub-1:call_7';

describe('public ACP subagent activity', () => {
  it('threads attributed subagent calls under their launch without interrupting the parent reply, and still asks for their permissions', async () => {
    await withTempDir('happier-acp-subagent-', async dir => {
      // Shape captured from agy acp 1.5.18: parent text, a launch, then a subagent call (with a
      // permission request) interleaved with the parent's reply.
      const script = writeAcpTestAgentScript({ dir, fileName: 'subagent.mjs', source: `
        import { createInterface } from 'node:readline';
        const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
        const update = body => send({ method: 'session/update', params: { sessionId: 'native-session', update: body } });
        const chunk = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
        const call = { toolCallId: ${JSON.stringify(SUBAGENT_CALL)}, kind: 'execute', title: 'echo alpha', rawInput: { CommandLine: 'echo alpha' } };
        let promptId;
        for await (const line of createInterface({ input: process.stdin })) {
          const message = JSON.parse(line);
          if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
          else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 'native-session' } });
          else if (message.method === 'session/prompt') {
            promptId = message.id;
            update({ sessionUpdate: 'tool_call', toolCallId: 'call_launch', kind: 'other', title: 'Run invoke_subagent', status: 'in_progress', rawInput: { Role: 'Alpha' } });
            update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_launch', status: 'completed' });
            chunk('I asked a subagent to run \`ec');
            update({ sessionUpdate: 'tool_call', ...call, status: 'pending' });
            send({ id: 'subagent-permission', method: 'session/request_permission', params: { sessionId: 'native-session',
              toolCall: { ...call, status: 'pending' }, options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }] } });
          } else if (message.id === 'subagent-permission') {
            update({ sessionUpdate: 'tool_call_update', toolCallId: ${JSON.stringify(SUBAGENT_CALL)}, status: 'completed', rawOutput: { output: 'alpha' } });
            chunk('ho alpha\` and it printed alpha.');
            send({ id: promptId, result: { stopReason: 'end_turn' } });
          } else if (message.id !== undefined && message.method) send({ id: message.id, result: {} });
        }
      ` });
      const approvals: HostSessionInteractionRequest[] = [];
      const dependencies: PublicAcpComposerDependencies = {
        pluginId: 'fixture', agentId: 'fixture', signal: new AbortController().signal, isCurrent: () => true,
        systemTools: { resolve: async () => ({ toolId: 'fixture', launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
        interactions: { request: (async (request: HostSessionInteractionRequest): Promise<HostSessionInteractionResult> => {
          approvals.push(request);
          return { requestId: 'approval', kind: 'approval', status: 'approved' };
        }) as PublicAcpComposerDependencies['interactions']['request'] },
        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
        models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
      };
      const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'host-session', cwd: dir }, {
        transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' } },
        definition: {
          mcp: { policy: 'drop' },
          toolNameResolver: ({ toolCallId }) => (toolCallId === 'call_launch' ? 'SubAgent' : null),
          subagentActivity: {
            createToolCallAttribution: () => ({ toolCallId }) => (
              toolCallId.startsWith('sub-1:') ? { subagentId: 'sub-1', launchToolCallId: 'call_launch' } : null
            ),
          },
        },
      }, dependencies);
      const events: AgentSessionRuntimeEvent[] = [];
      const subscription = runtime.watch(event => { events.push(event); });
      try {
        await runtime.send({ inputIds: ['input'], input: { text: 'launch' }, delivery: { kind: 'newTurn', turnId: 'turn' },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
        await vi.waitFor(() => expect(events.map(event => event.kind)).toContain('turn-complete'));
      } finally {
        subscription.dispose();
        await runtime.dispose();
      }

      const subagentEvents = events.filter(event => (event.kind === 'tool-call' || event.kind === 'tool-result')
        && event.toolCallId === SUBAGENT_CALL);
      expect(subagentEvents.map(event => event.kind)).toEqual(expect.arrayContaining(['tool-call', 'tool-result']));
      // A foreground tool call is the parent-reply boundary; a sidechain call never is.
      for (const event of subagentEvents) {
        expect(event).toMatchObject({ sidechainId: 'call_launch' });
        expect(isForegroundTurnRuntimeTranscriptEvent(event)).toBe(false);
      }
      const launch = events.find(event => event.kind === 'tool-call' && event.toolCallId === 'call_launch');
      expect(launch).toMatchObject({ toolName: 'SubAgent' });
      expect(launch).not.toHaveProperty('sidechainId');
      expect(events.filter(event => event.kind === 'message-delta' && event.channel === 'assistant')
        .map(event => event.kind === 'message-delta' ? event.text : '').join(''))
        .toBe('I asked a subagent to run `echo alpha` and it printed alpha.');
      expect(approvals).toHaveLength(1);
    });
  });
});
