import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { createNativeAgentSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperations';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { SessionRollbackRpcParams } from '@happier-dev/protocol/sessions/rollback';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { expect, it, vi } from 'vitest';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { assembleExternalMcpServer } from '@/mcp/createExternalPatMcpServer';
import { createMcpActionSettingsProvider } from '@/mcp/server/createMcpActionEnablementCore';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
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
    expect(JSON.parse(receipt!.text)).toMatchObject({
      ok: true, target, threadId: providerSessionId,
      ...(mode === 'workspace_only' ? { effects: { restoredScopes: ['workspace'] } } : {}),
    });
  } finally {
    await client.close();
    await mcp.close();
    await operations.resetOrDisposeRuntime();
  }
}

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
