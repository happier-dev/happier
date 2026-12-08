import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { accountSettingsParse } from '@happier-dev/protocol';
import { DaemonMcpServersTestRequestSchema } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { RpcHandler } from '@/api/rpc/types';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import * as probeStdioModule from '@/mcp/servers/probeMcpStdioServerTools';
import * as writeConfigModule from '@/mcp/runtime/writeSecureMcpRuntimeConfigFile';
import { registerMachineMcpServersRpcHandlers } from './rpcHandlers.mcpServers';
import { createMcpOwnerRpcContext, MCP_TEST_HOME_ID } from './mcpServers.testkit';

async function startFixtureHttpMcpServer(mode: 'ok' | 'bearer-401'): Promise<{ url: string; close: () => Promise<void> }> {
    const server = createServer(async (req, res) => {
        if (mode === 'bearer-401') {
            res.writeHead(401, {
                'www-authenticate': 'Bearer realm="mcp"',
                'content-type': 'application/json',
            }).end(JSON.stringify({ error: 'unauthorized' }));
            return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
        const mcp = new McpServer({ name: 'remote-fixture', version: '1.2.3' });
        mcp.server.registerCapabilities({ tools: {} });
        mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({
            tools: [{
                name: 'remote_ping',
                description: 'Ping remote server',
                inputSchema: { type: 'object' as const, properties: {} },
            }],
        }));
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, body);
        await transport.close();
        await mcp.close();
    });
    const port = await new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    });
    return {
        url: `http://127.0.0.1:${port}/mcp`,
        close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
    };
}

describe('rpcHandlers.mcpServers remote probe cost contracts (CM2-B8)', () => {
    it('probes remote HTTP MCP servers in-process with 0 child spawns, 0 temp config files, and 1 request schema parse (2 -> 1)', async () => {
        const remote = await startFixtureHttpMcpServer('ok');
        const safeParseSpy = vi.spyOn(DaemonMcpServersTestRequestSchema, 'safeParse');
        const writeConfigSpy = vi.spyOn(writeConfigModule, 'writeSecureMcpRuntimeConfigFile');
        const probeStdioSpy = vi.spyOn(probeStdioModule, 'probeMcpStdioServerTools');

        try {
            const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
            const rpcHandlerManager = {
                registerHandler: (method: string, handler: RpcHandler<unknown, unknown>) => {
                    handlers.set(method, async (raw) => handler(raw, createMcpOwnerRpcContext()));
                },
            };

            registerMachineMcpServersRpcHandlers({
                rpcHandlerManager: rpcHandlerManager as unknown as RpcHandlerManager,
                deps: {
                    hostHomeServerIdentityId: MCP_TEST_HOME_ID,
                    readCredentials: async () => ({
                        token: 'tok_remote_perf',
                        encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(3) },
                    }),
                    bootstrapAccountSettingsContext: async () => ({
                        source: 'none',
                        settings: accountSettingsParse({}),
                        settingsVersion: 0,
                        loadedAtMs: 0,
                        settingsSecretsReadKeys: [],
                        whenRefreshed: null,
                    }),
                },
            });

            const handler = handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_TEST)!;
            const res = (await handler({
                t: 'draft',
                machineId: 'm1',
                directory: '/',
                server: {
                    id: 'srv_remote_1',
                    name: 'remote_fixture',
                    transport: 'http',
                    remote: { url: remote.url, headers: {} },
                    env: {},
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                },
                binding: null,
            })) as Record<string, unknown>;

            expect(res.ok, JSON.stringify(res)).toBe(true);
            expect(res.toolCount).toBe(1);
            expect(res.toolNamesSample).toEqual(['remote_ping']);
            expect(res.serverInfo).toEqual({ name: 'remote-fixture', version: '1.2.3' });

            // Cost contracts:
            // - DaemonMcpServersTestRequestSchema.safeParse: 2 -> 1
            // - writeSecureMcpRuntimeConfigFile: 1 -> 0
            // - probeMcpStdioServerTools (child spawn): 1 -> 0
            expect(safeParseSpy).toHaveBeenCalledTimes(1);
            expect(writeConfigSpy).toHaveBeenCalledTimes(0);
            expect(probeStdioSpy).toHaveBeenCalledTimes(0);
        } finally {
            safeParseSpy.mockRestore();
            writeConfigSpy.mockRestore();
            probeStdioSpy.mockRestore();
            await remote.close();
        }
    });

    it('preserves mcp_sign_in_required error code when remote HTTP server challenges with 401 Bearer', async () => {
        const remote = await startFixtureHttpMcpServer('bearer-401');
        try {
            const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
            const rpcHandlerManager = {
                registerHandler: (method: string, handler: RpcHandler<unknown, unknown>) => {
                    handlers.set(method, async (raw) => handler(raw, createMcpOwnerRpcContext()));
                },
            };

            registerMachineMcpServersRpcHandlers({
                rpcHandlerManager: rpcHandlerManager as unknown as RpcHandlerManager,
                deps: {
                    hostHomeServerIdentityId: MCP_TEST_HOME_ID,
                    readCredentials: async () => ({
                        token: 'tok_remote_401',
                        encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(4) },
                    }),
                    bootstrapAccountSettingsContext: async () => ({
                        source: 'none',
                        settings: accountSettingsParse({}),
                        settingsVersion: 0,
                        loadedAtMs: 0,
                        settingsSecretsReadKeys: [],
                        whenRefreshed: null,
                    }),
                },
            });

            const handler = handlers.get(RPC_METHODS.DAEMON_MCP_SERVERS_TEST)!;
            const res = (await handler({
                t: 'draft',
                machineId: 'm1',
                directory: '/',
                server: {
                    id: 'srv_remote_401',
                    name: 'remote_auth',
                    transport: 'http',
                    remote: { url: remote.url, headers: {} },
                    env: {},
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                },
                binding: null,
            })) as Record<string, unknown>;

            expect(res.ok).toBe(false);
            expect(res.errorCode).toBe('mcp_sign_in_required');
        } finally {
            await remote.close();
        }
    });
});
