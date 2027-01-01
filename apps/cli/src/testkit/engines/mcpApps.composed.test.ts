import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readMcpAppToolResultV1 } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { sanitizeOpenCodeStyleMcpName } from '@happier-dev/plugin-sdk/agents/runtime';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { codeModeStdioServer, createCodeModePermissionFixture, openCodeModeMcpFixture } from '@/mcp/runtime/codeModeMcp.testkit';
import { withClaudeEngine, type ClaudeVendor } from './claude';
import { openSession } from './host';
import { withOpenCodeEngine, type OpenCodeVendor } from './opencode';
import type { SimulatedEngine } from './types';

afterEach(() => vi.unstubAllEnvs());

describe.runIf(process.platform === 'linux')('Managed MCP App results in native Sessions', () => {
  it.each(['claude', 'opencode'] as const)('retains the counter App in %s after reopening', async agent => {
    const withEngine: (run: (engine: SimulatedEngine & { vendor: ClaudeVendor | OpenCodeVendor }) => Promise<void>) => Promise<void> =
      agent === 'claude' ? withClaudeEngine : run => withOpenCodeEngine(run, 'managed-v2');

    await withEngine(async engine => {
      vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
      const { permission } = createCodeModePermissionFixture();
      const sessionId = 'code-mode-session';
      const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, encryptionMode: 'plain' });
      const registrations = 'enableV2McpRegistration' in engine.vendor
        ? engine.vendor.enableV2McpRegistration() : undefined;
      const calls = join(engine.cwd, 'mcp-calls');
      const fixture = await openCodeModeMcpFixture({
        featureEnabled: true,
        servers: [{
          ...codeModeStdioServer('records', [
            { name: 'counter', _meta: { ui: { resourceUri: 'ui://records/counter' } } },
            'ordinary',
          ], { calls }, {
            content: [{ type: 'text', text: 'Count is 3' }], structuredContent: { count: 3 },
            _meta: { details: 'app-only-fixture-data' },
          }),
          tools: { default: 'allow_all', overrides: {}, loading: 'every_turn' },
        }],
        profile: { agentId: agent, includeHappierMcpServer: false, agentAcceptsUserMcp: true, mcpPermissionHandler: permission },
        session: { rpcHandlerManager: rpc },
      });
      const nativeClient = new Client({ name: agent, version: agent === 'claude' ? '2.1.353' : '2.7.0' });
      let session: Awaited<ReturnType<typeof openSession>> | undefined;
      try {
        session = await openSession({ ...engine, fixtureSessionId: sessionId, mcpServers: fixture.profile.mcpServers }, 'Call counter and ordinary once each');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        let openCodeServerName: string | undefined;
        if (registrations) {
          expect(registrations.size).toBe(1);
          const registration = [...registrations][0];
          if (!registration) throw new Error('OpenCode did not register the MCP server');
          const [name, config] = registration;
          openCodeServerName = sanitizeOpenCodeStyleMcpName(name);
          const [command, ...args] = config.command;
          await nativeClient.connect(new StdioClientTransport({ command, args, env: config.environment }));
        } else {
          const config = fixture.profile.mcpServers.records!;
          await nativeClient.connect(new StdioClientTransport({ command: config.command, args: [...(config.args ?? [])], env: config.env }));
        }
        await expect(nativeClient.listTools()).resolves.toMatchObject({
          tools: [{ name: 'counter' }, { name: 'ordinary' }],
        });

        const args = { namespace: 'main', key: 'first' };
        for (const tool of ['counter', 'ordinary']) {
          const result = await nativeClient.callTool({ name: tool, arguments: args });
          const blocks = Array.isArray(result.content) ? result.content : [];
          const id = `toolu_${tool}`;
          if (agent === 'claude') {
            // The captured SDK tool-use/result frames carry the same text in message.content
            // and tool_use_result. The latter is where the live Claude result kept MCP metadata.
            const content = blocks.map(block => block.type === 'text' ? block.text : '').join('');
            await engine.vendor.replay!([
              { type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
                message: { role: 'assistant', id: '$id', model: 'recorded-gateway-model', content: [
                  { type: 'tool_use', id, name: `mcp__records__${tool}`, input: args },
                ] } },
              { type: 'user', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] },
                tool_use_result: { ...result, content } },
            ]);
          } else {
            // Same tool frames as opencode-v2-multi-step.json. OpenCode's MCP success
            // frame carries text and its own metadata, with no MCP result _meta.
            expect(blocks).not.toContainEqual(expect.objectContaining({ text: expect.stringContaining('app-only-fixture-data') }));
            const data = { sessionID: '$conversation', assistantMessageID: '$assistant', id };
            await engine.vendor.replay!([
              { type: 'session.tool.input.started', data: { ...data, name: `${openCodeServerName}_${tool}` } },
              { type: 'session.tool.called', data: { ...data, input: args, executed: false } },
              { type: 'session.tool.success', data: { ...data, content: blocks, metadata: { truncated: false }, executed: false } },
            ]);
          }
        }
        await engine.vendor.say('Both tools ran.');
        await engine.vendor.finishTurn();
        const outcome = await session.outcome();
        expect(await readFile(calls, 'utf8')).toBe('counter\nordinary\n');

        const checkTranscript = async (conversation: Awaited<ReturnType<typeof openSession>>) => {
          const { rows } = conversation.readAppTranscriptSources();
          const tools = reducer(createReducer(), rows, null).messages.flatMap(row => row.kind === 'tool-call' ? [row.tool] : []);
          const counter = tools.find(tool => tool.name === 'mcp__records__counter');
          const ordinary = tools.find(tool => tool.name === 'mcp__records__ordinary');
          expect(ordinary?.state).toBe('completed');
          expect(readMcpAppToolResultV1(ordinary?.result)).toBeNull();
          expect(ordinary?.mcpApp).toBeUndefined();
          expect(counter?.state).toBe('completed');
          const app = readMcpAppToolResultV1(counter?.result);
          expect(app).toMatchObject({
            appRef: expect.any(String),
            result: { content: [{ type: 'text', text: 'Count is 3' }], structuredContent: { count: 3 } },
          });
          expect(counter?.mcpApp).toMatchObject({ appRef: app?.appRef, input: args, result: app?.result });
          await expect(rpc.handleRequest({
            method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1}`,
            params: { sessionId, appRef: app?.appRef },
            authorization: { kind: 'session.mcpApp', sessionId, accountId: 'contributor' },
            callerAuthority: 'present_user',
          }, undefined, 'authenticated_home_socket')).resolves.toMatchObject({
            ok: true, result: { html: expect.stringContaining('<p>counter:') },
          });
          return app?.appRef;
        };
        const beforeReopen = await checkTranscript(session);
        expect(outcome).toEqual({ status: 'completed', reason: '' });
        session = await session.reopen(null);
        expect(await checkTranscript(session)).toBe(beforeReopen);
      } finally {
        await session?.dispose();
        await nativeClient.close();
        await fixture.close();
        await permission.reset();
      }
    });
  });
});
