import { createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createNativeAgentCurrentSessionUiServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { describe, expect, it, vi } from 'vitest';
import { COPILOT_ACP_RUNTIME_DEFINITION } from '@happier-dev/plugins-copilot/agent';
import { activate as activateQwen, PLUGIN_MANIFEST as qwenManifest } from '@happier-dev/plugins-qwen/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HostSessionInteractionRequest, HostSessionInteractionResult } from '@/agent/runtime/state/currentSessionUiTypes';
import { isForegroundTurnRuntimeTranscriptEvent } from '@happier-dev/agent-session-host/runtimeTranscriptScope';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpExecutionRunConversation, createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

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

it.each([
  { name: 'live launch handle', agentId: 'launch', streamsBeforeCompletion: true },
  { name: 'Copilot 1.0.124 agent UUID', agentId: 'b4bce1de-547f-449f-8390-479bdf9cd71d', streamsBeforeCompletion: false },
])('keeps Copilot child text on its task with a $name', async ({ agentId, streamsBeforeCompletion }) => {
  await withTempDir('happier-acp-copilot-child-', async dir => {
    // github/copilot-cli#4106 documents the task handle and the vendor agentId annotation.
    const script = writeAcpTestAgentScript({ dir, fileName: 'copilot.mjs', source: `
      import { createInterface } from 'node:readline';
      const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
      const update = value => send({ method: 'session/update', params: { sessionId: 'native', update: value } });
      const blockingTool = { toolCallId: 'blocking-tool', kind: 'read', title: 'Read README.md', status: 'pending' };
      let promptId;
      for await (const line of createInterface({ input: process.stdin })) {
        const message = JSON.parse(line);
        if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 'native' } });
        else if (message.method === 'session/prompt') {
          promptId = message.id;
          update({ sessionUpdate: 'tool_call', toolCallId: 'launch', title: 'Explore', kind: 'other', status: 'pending',
            rawInput: { name: 'task', agent_type: 'explore', description: 'Inspect the README', prompt: 'Read README.md' } });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Child inspecting' },
            _meta: { 'github.com/copilot': { agentId: ${JSON.stringify(agentId)} } } });
          send({ method: 'session/request_permission', id: 'release', params: { sessionId: 'native', toolCall: blockingTool,
            options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] } });
        } else if (message.id === 'release') {
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'launch', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Child inspecting' } }],
            rawOutput: { content: 'Child inspecting', detailedContent: 'Child inspecting' } });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Parent completed' } });
          send({ id: promptId, result: { stopReason: 'end_turn' } });
        } else if (message.id !== undefined) send({ id: message.id, result: {} });
      }
    ` });
    const permission = Promise.withResolvers<HostSessionInteractionResult>();
    const requestPermission = vi.fn(() => permission.promise);
    const runtime = await createPublicAcpSession({ kind: 'create', sessionId: 'host-session', cwd: dir }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'copilot-cli' } },
      definition: COPILOT_ACP_RUNTIME_DEFINITION,
    }, {
      pluginId: 'happier.agent.copilot', agentId: 'copilot', signal: new AbortController().signal, isCurrent: () => true,
      sidechainSession: { enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }) },
      systemTools: { resolve: async ({ toolId }) => ({ toolId, launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
      interactions: { request: requestPermission as PublicAcpComposerDependencies['interactions']['request'] },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = runtime.watch(event => { events.push(event); });
    try {
      await runtime.send({ inputIds: ['input'], input: { text: 'Delegate' }, delivery: { kind: 'newTurn', turnId: 'turn' },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
      await vi.waitFor(() => expect(requestPermission).toHaveBeenCalled());
      const launch = events.find(event => event.kind === 'tool-call' && event.toolCallId === 'launch');
      expect(launch).toMatchObject({ toolName: 'SubAgent', input: { sidechainId: expect.any(String) } });
      const sidechainId = launch?.kind === 'tool-call' && launch.input && typeof launch.input === 'object'
        && 'sidechainId' in launch.input ? launch.input.sidechainId : undefined;
      if (typeof sidechainId !== 'string') throw new Error('Missing Copilot child transcript anchor');
      const liveChildDeltas = events.filter(event => event.kind === 'message-delta')
        .map(event => ({ text: event.text, sidechainId: event.sidechainId }));
      if (streamsBeforeCompletion) expect(liveChildDeltas).toEqual([{ text: 'Child inspecting', sidechainId }]);
      expect(events.some(event => event.kind === 'turn-complete')).toBe(false);
      permission.resolve({ requestId: 'approval', kind: 'approval', status: 'approved' });
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete' })));
      const childAnswers = events.filter(event => (event.kind === 'message-delta' || event.kind === 'transcript-message-committed')
        && event.text === 'Child inspecting');
      expect(childAnswers).toContainEqual(expect.objectContaining({ sidechainId }));
      expect(childAnswers).toHaveLength(1);
      const parent = events.find(event => event.kind === 'message-delta' && event.text === 'Parent completed');
      expect(parent).toBeDefined();
      expect(parent).not.toHaveProperty('sidechainId');
    } finally {
      permission.resolve({ requestId: 'approval', kind: 'approval', status: 'approved' });
      subscription.dispose();
      await runtime.dispose();
    }
  });
});

it.each([true, false])('threads Qwen child activity and scopes its Run approval using the native request launch (%s)', async namesLaunch => {
  await withTempDir('happier-acp-qwen-child-', async dir => {
    // Qwen Code v0.29.7 ToolCallEmitter and SubAgentTracker attach parentToolCallId
    // to child tool starts/results in _meta. The subprocess stands in for Qwen.
    const script = writeAcpTestAgentScript({ dir, fileName: 'qwen.mjs', source: `
      import { createInterface } from 'node:readline';
      const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
      const update = value => send({ method: 'session/update', params: { sessionId: 'native', update: value } });
      const child = { provenance: 'subagent', parentToolCallId: 'launch', subagentType: 'Explore', toolName: 'read_file' };
      let promptId;
      for await (const line of createInterface({ input: process.stdin })) {
        const message = JSON.parse(line);
        if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 'native' } });
        else if (message.method === 'session/prompt') {
          promptId = message.id;
          update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Child thinking' },
            _meta: { parentToolCallId: 'launch', subagentType: 'Explore' } });
          update({ sessionUpdate: 'tool_call', toolCallId: 'launch', title: 'Agent', kind: 'other', status: 'in_progress',
            rawInput: { subagent_type: 'Explore' }, _meta: { toolName: 'agent', provenance: 'builtin' } });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Child inspecting' },
            _meta: { parentToolCallId: 'launch', subagentType: 'Explore' } });
          update({ sessionUpdate: 'tool_call', toolCallId: 'child', title: 'ReadFile', kind: 'read', status: 'in_progress',
            rawInput: { file_path: 'README.md' }, _meta: child });
          send({ method: 'session/request_permission', id: 'release', params: { sessionId: 'native',
            toolCall: { toolCallId: 'child', title: 'ReadFile', kind: 'read', status: 'pending', rawInput: { file_path: 'README.md' }, _meta: ${namesLaunch ? 'child' : '{ toolName: "read_file" }'} },
            options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] } });
        } else if (message.id === 'release') {
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'child', status: 'completed', rawOutput: { output: 'child result' } });
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'launch', status: 'completed' });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Parent completed' } });
          send({ id: promptId, result: { stopReason: 'end_turn' } });
        } else if (message.id !== undefined) send({ id: message.id, result: {} });
      }
    ` });
    const signal = new AbortController().signal;
    const rpc = new ServerBoundPermissionRpcHandlerManager('host-session');
    const session = createMutableApiSessionClientFixture({
      sessionId: 'host-session',
      overrides: { rpcHandlerManager: rpc as unknown as ApiSessionClient['rpcHandlerManager'] },
    });
    const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Qwen Run helper test]' });
    handler.setPermissionMode('default');
    const scope = createRunScopedExecutionPermissionHandler({
      runId: 'run-1', sidechainId: 'run-sidechain', controllerOccurrenceId: 'run-occurrence',
      parentSessionId: session.sessionId, handler, readInteractionMode: () => 'prompt_in_execution_scope',
    });
    const { interactions } = createNativeAgentCurrentSessionUiServices({
      permissionHandler: scope.handler, sessionId: session.sessionId, runSidechainId: 'run-sidechain',
      pluginId: qwenManifest.id, contributionId: 'qwen', runtimeId: 'qwen',
      occurrenceId: 'run-occurrence', signal, isCurrent: () => true,
    });
    const unavailable = createUnavailablePluginServices();
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: qwenManifest.id, agentId: 'qwen', signal, isCurrent: () => true,
      sidechainSession: { enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }) },
      systemTools: { resolve: async ({ toolId }) => ({ toolId, launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
      interactions,
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    };
    const agent = PluginAgentContributionV2Schema.parse(qwenManifest.contributes.agents?.find(candidate => candidate.id === 'qwen'));
    const host = await createPluginTestkit({ manifest: qwenManifest, module: { activate: activateQwen } });
    const context = createAcpSessionRuntimeContextFixture({
      agent, pluginId: qwenManifest.id, sessionId: 'host-session', directory: dir, signal,
      services: { ...unavailable, connectedAccounts: { ...unavailable.connectedAccounts, getBinding: async () => null } },
      protocols: { acp: {
        open: (request, options) => createPublicAcpSession(request, options, dependencies),
        openExecutionRunConversationV1: (request, options) => createPublicAcpExecutionRunConversation(request, options, dependencies),
      } },
    });
    try {
      const factory = host.registration('agents', agent.id)?.factory;
      const native = await factory?.({ plugin: { id: qwenManifest.id, version: qwenManifest.version }, agent: { id: agent.id }, signal });
      if (!native?.sessions) throw new Error('Qwen Session factory unavailable');
      const runtime = await native.sessions.open({ kind: 'create', sessionId: 'host-session', cwd: dir }, context.context);
      const events: AgentSessionRuntimeEvent[] = [];
      const subscription = runtime.watch(event => { events.push(event); });
      try {
        await runtime.send({ inputIds: ['input'], input: { text: 'Delegate' }, delivery: { kind: 'newTurn', turnId: 'turn' },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'tool-call', toolCallId: 'child' })));
        const launch = events.find(event => event.kind === 'tool-call' && event.toolCallId === 'launch');
        expect(launch).toMatchObject({ toolName: 'SubAgent', input: { sidechainId: expect.any(String) } });
        const sidechainId = launch?.kind === 'tool-call' && launch.input && typeof launch.input === 'object'
          && 'sidechainId' in launch.input ? launch.input.sidechainId : undefined;
        if (typeof sidechainId !== 'string') throw new Error('Missing Qwen child transcript anchor');
        expect(events).toContainEqual(expect.objectContaining({ kind: 'tool-call', toolCallId: 'child', sidechainId }));
        const liveChildDeltas = events.filter(event => event.kind === 'message-delta')
          .map(event => ({ channel: event.channel, text: event.text, sidechainId: event.sidechainId }));
        expect(liveChildDeltas).toEqual([
          { channel: 'reasoning', text: 'Child thinking', sidechainId },
          { channel: 'assistant', text: 'Child inspecting', sidechainId },
        ]);
        expect(events.some(event => event.kind === 'turn-complete')).toBe(false);
        await vi.waitFor(() => expect(Object.keys(session.__getAgentState().requests ?? {})).toHaveLength(1));
        const [requestId, pendingRequest] = Object.entries(session.__getAgentState().requests ?? {})[0]!;
        expect(pendingRequest).toMatchObject({
          toolCallId: 'child', sidechainId: namesLaunch ? sidechainId : 'run-sidechain',
        });
        const respond = rpc.handlers.get('session.permission.respond');
        if (!respond) throw new Error('Missing Session permission response route');
        if (!pendingRequest.nativeChoices) throw new Error('Missing native approval choice');
        await respond({
          id: requestId,
          nativeChoice: { requirementId: pendingRequest.nativeChoices.requirementId, choiceId: 'allow' },
        });
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete' })));
        expect(events).toContainEqual(expect.objectContaining({ kind: 'tool-result', toolCallId: 'child', sidechainId }));
        expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', text: 'Parent completed' }));
      } finally {
        await scope.dispose('test cleanup');
        subscription.dispose();
        await runtime.dispose();
      }
    } finally {
      try { await context.dispose(); } finally { await host.dispose(); await session.close(); }
    }
  });
});
