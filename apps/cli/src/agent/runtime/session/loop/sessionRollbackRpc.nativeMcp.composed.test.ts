import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { createNativeAgentSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperations';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { SessionRollbackRpcParams } from '@happier-dev/protocol/sessions/rollback';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { expect, it, vi } from 'vitest';

import { createPublicAcpSession } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { assembleExternalMcpServer } from '@/mcp/createExternalPatMcpServer';
import { createMcpActionSettingsProvider } from '@/mcp/server/createMcpActionEnablementCore';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { withTempDir } from '@/testkit/fs/tempDir';
import { withCodexNativeAttachFixture } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';
import {
  createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture,
} from '../../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createClaudeAgentSdkTurnOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';
import { createOpenCodeServerRuntimeAssembly } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly';
import { createContextFixture } from '../../../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';
import { createPiAgentRuntime } from '../../../../../../../packages/plugins/pi/src/agent/runtime/engine';
import { hostBoundaries } from '../../../../../../../packages/plugins/pi/src/agent/runtime/nativeProcess.test-support';
import { createQwenAgentRuntime } from '../../../../../../../packages/plugins/qwen/src/agent/factory';
import { PLUGIN_MANIFEST as qwen } from '../../../../../../../packages/plugins/qwen/src/manifest';

import { registerSessionRollbackRpcHandler, resolveSessionRollbackRuntimeFacet } from './sessionRollbackRpc';

type VendorBoundary = Extract<AgentSessionRuntimeEvent, { kind: 'turn-rollback-boundary' }>;
const workspace = '/repo';
const target = { type: 'before_user_message', userMessageSeq: 7 } as const;

function controlContext(sessionId: string): AgentSessionRuntimeContext {
  // These fixtures don't share an active-input or model service between Sessions.
  return {
    signal: new AbortController().signal,
    session: { id: sessionId, services: {
      activeInput: { bind: () => ({ dispose() {} }) },
      models: { bind: () => ({ dispose() {} }) },
    } },
  } as unknown as AgentSessionRuntimeContext;
}

async function rewindFromMcp(input: Readonly<{
  runtime: AgentSessionRuntime;
  sessionId: string;
  providerSessionId: string;
  turnId: string;
  checkpoint?: VendorBoundary['providerCheckpoint'];
  prepareVendor?: (operations: ReturnType<typeof createNativeAgentSessionOperations>['operations']) => Promise<void>;
  mode: NonNullable<SessionRollbackRpcParams['mode']>;
  respondToVendor?: () => Promise<void>;
}>) {
  const { runtime, sessionId, providerSessionId, turnId, checkpoint, mode, respondToVendor } = input;
  const { operations } = createNativeAgentSessionOperations({
    host: {
      logger: { debug() {}, warn() {}, infoFile() {} },
      classifyRuntimeIssue: () => { throw new Error('Unexpected runtime issue'); },
    },
    session: runtime,
    expectedSessionId: sessionId,
    expectedProviderSessionId: providerSessionId,
    directFacets: {
      context: controlContext(sessionId),
      cwd: workspace,
      connectedAccounts: [],
      capabilities: { open: ['resume'], delivery: ['newTurn'], cancel: false, conversationRollback: true },
      observeProviderSessionIdOnStartup: true,
      cancellation: { declared: false },
      configuration: { declared: false },
      compaction: { capability: null },
    },
    // The persisted Turn is the storage boundary of a reopened Session.
    ...(checkpoint === undefined ? {} : {
      initialRollbackTurns: [{ turnId, userMessageSeq: target.userMessageSeq, providerCheckpoint: checkpoint, rollbackEligible: true }],
    }),
    interactionLifecycle: {
      onTurnTerminal() {},
      getLastObservedMessageSeq: () => 10,
      publishRollbackRanges: async () => {},
      onRollbackApplied() {},
    },
  });
  const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
  registerSessionRollbackRpcHandler(rpc, () => ({ ...resolveSessionRollbackRuntimeFacet(operations), runtimeBound: true }));
  const credentials = { token: 'mcp-fixture', encryption: null, credentialProvenance: 'stored_session' } as const;
  const actionsSettingsProvider = createMcpActionSettingsProvider();
  const { sessionRollback } = createCliActionDeps({
    credentials, sessionId, token: credentials.token, mode: 'plain', ctx: null, actionsSettingsProvider,
    // In-process transport stands in for the Home-to-runner socket.
    invokeBoundSessionRpc: (method, params) => rpc.handleRequest({ method: `${sessionId}:${method}`, params }),
  });
  const executor = createActionExecutor({
    sessionRollback,
    readActionsSettings: () => normalizeActionsSettingsV1({
      v: 1, approvalWaivedSurfaces: { 'session.rollback': ['mcp'] },
    }),
  });
  const { mcp } = assembleExternalMcpServer({
    credentials, actionsSettingsProvider, usesApiToken: false, executor,
    getDefaultSessionAddress: () => ({ serverId: 'home', sessionId }),
  });
  const client = new Client({ name: 'outside-rewind-test', version: '1' });
  const [outside, inside] = InMemoryTransport.createLinkedPair();
  try {
    await input.prepareVendor?.(operations);
    await mcp.connect(inside);
    await client.connect(outside);
    await vi.waitFor(() => expect(operations.readSessionIdentity()).toEqual({ sessionId: providerSessionId }));
    const [response] = await Promise.all([
      client.callTool({ name: 'action_execute', arguments: {
        actionId: 'session.rollback', input: { sessionId, target, mode },
      } }).then(result => {
        expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
        return result;
      }),
      respondToVendor?.(),
    ]);
    expect(response.content).toEqual([{ type: 'text', text: expect.any(String) }]);
    const [receipt] = response.content as Array<{ text: string }>;
    const result: unknown = JSON.parse(receipt!.text);
    expect(result).toMatchObject({
      ok: true, target, threadId: providerSessionId,
      ...(mode === 'workspace_only' ? { effects: { restoredScopes: ['workspace'] } } : {}),
    });
    return result;
  } finally {
    await client.close();
    await mcp.close();
    await operations.resetOrDisposeRuntime();
  }
}

it('reports a partial Qwen workspace restore when outside MCP rewinds an older checkpoint after resume', async () => {
  await withTempDir('mcp-qwen-rewind-', async directory => {
    const sessionId = 'mcp-qwen-session';
    const turnId = 'happier-turn';
    // The Qwen Code 0.29.7 wire uses different IDs for branching, grouping and rewind.
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'qwen.mjs', source: String.raw`
      import { createInterface } from 'node:readline';
      const sessionId = 'qwen-native';
      let loaded = false;
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        let result;
        if (method === 'initialize') {
          result = { protocolVersion: 1, agentInfo: { name: 'qwen-code', version: '0.29.7' },
            agentCapabilities: { loadSession: true } };
        } else if (method === 'session/new') {
          result = { sessionId };
        } else if (method === 'session/prompt' && params.sessionId === sessionId) {
          result = { stopReason: 'end_turn', _meta: { 'qwen.branchPoint': {
            assistantRecordUuid: 'answer', checkpointUuid: 'branch-point',
          } } };
        } else if (method === 'session/load' && params.sessionId === sessionId) {
          loaded = true;
          result = {};
        } else if (loaded && params.sessionId === sessionId) {
          if (method === 'qwen/status/session/message_groups') {
            result = { snapshot: 'groups', groups: [{ id: 'group', recordIds: ['question', 'answer'] }] };
          } else if (method === 'qwen/status/session/turn_index') {
            const page = { v: 1, sessionId, snapshot: 'turns', totalTurns: 2 };
            if (params.start === undefined) result = { ...page, start: 1, turns: [
              { ordinal: 1, turnId: 'later', kind: 'prompt', historyPromptId: 'qwen-native########91' },
            ] };
            if (params.start === 0 && params.snapshot === page.snapshot) result = { ...page, start: 0, turns: [
              { ordinal: 0, turnId: 'group', kind: 'prompt', historyPromptId: 'qwen-native########17' },
            ] };
          } else if (method === 'qwen/control/session/rewind'
              && params.promptId === 'qwen-native########17' && params.rewindFiles === true) {
            result = { success: true, filesFailed: ['unrestored.txt'] };
          }
        }
        const error = { code: -32602, message: method };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error }) }) + '\n');
      }
    ` });
    const signal = new AbortController().signal;
    const agent = PluginAgentContributionV2Schema.parse(qwen.contributes.agents?.find(value => value.id === 'qwen'));
    const services = createUnavailablePluginServices();
    const host = createAcpSessionRuntimeContextFixture({
      agent, pluginId: qwen.id, sessionId, signal, directory,
      services: { ...services, connectedAccounts: { ...services.connectedAccounts, async getBinding() { return null; } } },
      protocols: { acp: {
        open: (request, options) => createPublicAcpSession(request, options, {
          pluginId: qwen.id, agentId: agent.id, signal, isCurrent: () => true,
          systemTools: { resolve: async () => ({ toolId: 'qwen-cli',
            launch: { kind: 'binary', executablePath: process.execPath, args: [script] } }) },
          interactions: host.context.session.services.interactions,
          media: host.context.session.services.media,
          models: host.context.session.services.models,
          modes: host.context.session.services.modes,
        }),
        async openExecutionRunConversationV1() { throw new Error('Unexpected Run'); },
      } },
    });
    try {
      const factory = createQwenAgentRuntime({ plugin: qwen, agent, signal });
      const original = await factory.sessions.open({ kind: 'create', sessionId, cwd: directory }, host.context);
      const events: AgentSessionRuntimeEvent[] = [];
      const terminal = Promise.withResolvers<AgentSessionRuntimeEvent>();
      const subscription = original.watch(event => {
        events.push(event);
        if (event.kind === 'runtime-ended' || event.kind === 'turn-complete'
          || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') terminal.resolve(event);
      });
      try {
        const admission = await original.send({ inputIds: ['input'], input: { text: 'Change a file' }, delivery: { kind: 'newTurn', turnId } });
        expect(admission.status).toBe('admitted');
        expect(await terminal.promise).toMatchObject({ kind: 'turn-complete', turnId });
      } finally {
        subscription.dispose();
        await original.dispose();
      }
      const boundary = events.find(event => event.kind === 'turn-rollback-boundary' && event.turnId === turnId);
      if (boundary?.kind !== 'turn-rollback-boundary') throw new Error('Qwen did not publish its checkpoint');
      const providerSessionId = events.find(event => event.kind === 'provider-session-id')?.providerSessionId;
      if (!providerSessionId) throw new Error('Qwen did not publish its native Session ID');
      const runtime = await factory.sessions.open({ kind: 'resume', sessionId, providerSessionId, cwd: directory }, host.context);
      const receipt = await rewindFromMcp({
        runtime, sessionId, providerSessionId, turnId, checkpoint: boundary.providerCheckpoint, mode: 'conversation_and_workspace',
      });
      expect(receipt).toMatchObject({ effects: {
        restoredScopes: ['conversation'],
        failedScopes: [{ scope: 'workspace', code: 'provider_workspace_restore_failed' }],
      } });
    } finally { await host.dispose(); }
  });
});

it('sends the Codex checkpoint turn to the app-server through outside MCP rewind', async () => {
  await withCodexNativeAttachFixture(async (fixture) => {
    const runtime = await fixture.openConfiguredSession();
    await rewindFromMcp({
      runtime, sessionId: 'actual-happier-session', providerSessionId: 'fresh-thread',
      turnId: 'happier-turn', checkpoint: 'vendor-turn-at-cut', mode: 'conversation_only',
    });
    expect(fixture.requests).toContainEqual({
      method: 'thread/revert', params: { threadId: 'fresh-thread', beforeTurnId: 'vendor-turn-at-cut' },
    });
  });
});

it('stages and commits the exact OpenCode incoming message through outside MCP rewind', async () => {
  const sessionId = 'mcp-opencode-session';
  const baseUrl = 'http://127.0.0.1:49205';
  const nativePath = '/api/session/oc-session-v2';
  const rewindRequests: unknown[] = [];
  const ctx = createContextFixture({
    managedServerBaseUrl: baseUrl,
    managedServerRequest: async ({ pathAndQuery, method, body }) => {
      const path = pathAndQuery.split('?')[0];
      if (path.startsWith(`${nativePath}/revert/`)) {
        rewindRequests.push({ path, method, ...(body ? { body: JSON.parse(new TextDecoder().decode(body)) } : {}) });
      }
      const payload = path === '/api/info'
        ? { version: '2.0.15', pid: 123, urls: [], paths: { tmp: '/tmp' } }
        : path === `${nativePath}/revert/stage`
          ? { data: { messageID: 'native-user-point', files: [] } }
          : { data: { id: 'oc-session-v2' } };
      const found = path === '/api/info' || path === '/api/session' || path.startsWith(nativePath);
      return {
        ok: found, status: found ? 200 : 404, statusText: found ? 'OK' : 'Not Found',
        headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify(payload)).body,
      };
    },
  });
  const assembly = await createOpenCodeServerRuntimeAssembly({
    ctx, directory: workspace, happierSessionId: sessionId,
    endpoint: { mode: 'external-attach', baseUrl, credential: null },
    request: {
      kind: 'create', sessionId, cwd: workspace,
      configuration: {
        mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 },
        options: { opencodeCliGeneration: { value: 'auto', updatedAtMs: 1 } },
      },
    },
  });
  try {
    await rewindFromMcp({
      runtime: assembly.runtime, sessionId, providerSessionId: 'oc-session-v2', turnId: 'oc-turn',
      checkpoint: { kind: 'opencode_incoming_message_id', messageId: 'native-user-point' }, mode: 'conversation_only',
    });
    expect(rewindRequests).toEqual([
      { method: 'POST', path: `${nativePath}/revert/stage`, body: { messageID: 'native-user-point', files: false } },
      { method: 'POST', path: `${nativePath}/revert/commit` },
    ]);
  } finally { await assembly.dispose(); }
});

it('sends the actual Claude prompt UUID to SDK file rewind through outside MCP', async () => {
  const sessionId = 'mcp-claude-session';
  const providerSessionId = 'native-files';
  const turnId = 'files-turn';
  const exec = createSdkExecFixture();
  const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
  const operations = createClaudeAgentSdkTurnOperations({
    ctx, directory: workspace, launchEnv: {}, permissionMode: 'default',
    initialProviderSessionId: providerSessionId, happierSessionId: sessionId, enableFileCheckpointing: true,
  });
  const runtime = createClaudeNativeSessionRuntimeFromOperations(operations, {
    kind: 'resume', sessionId, cwd: workspace, providerSessionId,
  }, controlContext(sessionId));
  const boundaries: VendorBoundary[] = [];
  const subscription = runtime.watch(event => { if (event.kind === 'turn-rollback-boundary') boundaries.push(event); });
  try {
    let userMessageId: string;
    await rewindFromMcp({
      runtime, sessionId, providerSessionId, turnId, mode: 'workspace_only',
      async prepareVendor(hostOperations) {
        await hostOperations.sendTurnPrompt('Change a file', {
          localId: 'files-input', turnId, userMessageSeq: target.userMessageSeq,
        });
        const user = exec.written.find(row => typeof row === 'object' && row !== null && Reflect.get(row, 'type') === 'user');
        expect(user).toMatchObject({ uuid: expect.any(String) });
        userMessageId = Reflect.get(user as object, 'uuid');
        await exec.processes[0]!.emit({ type: 'result', subtype: 'success', is_error: false, session_id: providerSessionId });
        await vi.waitFor(() => expect(boundaries).toHaveLength(1));
        expect(boundaries[0]).toMatchObject({ turnId, providerCheckpoint: {
          kind: 'claude_sdk_user_message_id', userMessageId,
        } });
      },
      async respondToVendor() {
        const request = await vi.waitFor(() => {
          const row = exec.written.find(value => typeof value === 'object' && value !== null
            && Reflect.get(value, 'type') === 'control_request' && Reflect.get(value, 'request')?.subtype === 'rewind_files');
          expect(row).toMatchObject({ request: { user_message_id: userMessageId } });
          return row as object;
        });
        await exec.emit({ type: 'control_response', response: {
          subtype: 'success', request_id: Reflect.get(request, 'request_id'), response: { canRewind: true },
        } });
      },
    });
  } finally {
    subscription.dispose();
    await runtime.dispose();
  }
});

it('sends the Pi user entry to the native rewind command through outside MCP', async () => {
  const sessionId = 'mcp-pi-session';
  const state = { sessionId: 'pi-session', sessionFile: '/native/pi-session.jsonl', messageCount: 6 };
  const boundary = hostBoundaries(undefined, state);
  const vendorRewindRequests: unknown[] = [];
  boundary.write.mockImplementation(async (command) => {
    if (!command || typeof command !== 'object' || Array.isArray(command)) throw new Error('Expected Pi RPC command');
    const args = boundary.spawn.mock.calls[0]![0].launch.args!;
    const configIndex = args.indexOf('--happier-tools-config');
    let data = {};
    if (command.type === 'get_state') data = state;
    if (command.type === 'get_commands') {
      data = { commands: [{ name: 'happier-rewind-native-turn', source: 'extension', sourceInfo: { path: args[configIndex - 1] } }] };
    }
    if (command.type === 'prompt' && command.message === '/happier-rewind-native-turn') {
      const request = JSON.parse(await readFile(join(dirname(args[configIndex + 1]!), 'conversation-rollback.json'), 'utf8'));
      vendorRewindRequests.push(request);
      await boundary.emit({ type: 'happier-pi-native-rewind', operationId: request.operationId, status: 'applied' });
      data = { disposition: 'handled' };
    }
    await boundary.emit({ type: 'response', id: command.id, command: command.type, success: true, data });
  });
  const runtime = await createPiAgentRuntime().sessions.open({ kind: 'create', sessionId, cwd: workspace }, boundary.context);
  await rewindFromMcp({
    runtime, sessionId, providerSessionId: state.sessionId, turnId: 'pi-turn',
    checkpoint: { kind: 'pi_session_entry', entryId: 'second-reply', userEntryId: 'second-prompt' }, mode: 'conversation_only',
  });
  expect(vendorRewindRequests).toEqual([expect.objectContaining({
    providerSessionId: state.sessionId, userEntryId: 'second-prompt',
  })]);
});
