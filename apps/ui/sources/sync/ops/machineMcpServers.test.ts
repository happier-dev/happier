import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';

const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcWithServerScopeMock,
}));

describe('machine MCP servers ops (server-scoped routing)', () => {
    beforeEach(() => {
        machineRpcWithServerScopeMock.mockReset();
    });

    it('requests explicit workspace scope through server-scoped detect and accepts legacy responses', async () => {
        const legacyResponse = {
            ok: true,
            servers: [{
                provider: 'claude',
                name: 'project-tools',
                transport: 'stdio',
                stdio: { command: 'node', args: [] },
                envKeys: [],
                enabled: true,
                source: { kind: 'project', path: '/tmp/.mcp.json' },
            }],
            warnings: [],
        };
        machineRpcWithServerScopeMock.mockResolvedValueOnce(legacyResponse);
        const { machineMcpServersDetect } = await import('./machineMcpServers');

        const res = await machineMcpServersDetect('machine-1', { directory: '/tmp', providers: ['claude'] }, { serverId: 'server-a' });

        expect(res).toEqual(legacyResponse);
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: RPC_METHODS.DAEMON_MCP_SERVERS_DETECT,
            payload: expect.objectContaining({ machineId: 'machine-1', directory: '/tmp', providers: ['claude'], supportsExplicitWorkspaceRoot: true }),
        }));
    });

    it('routes daemon mcpServers.test through server-scoped machine rpc', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, toolCount: 1, durationMs: 10 });
        const { machineMcpServersTest } = await import('./machineMcpServers');

        const res = await machineMcpServersTest(
            'machine-1',
            {
                t: 'byId',
                directory: '/tmp',
                serverId: 'srv_1',
            },
            { serverId: 'server-a' },
        );

        expect(res).toEqual({ ok: true, toolCount: 1, durationMs: 10 });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: RPC_METHODS.DAEMON_MCP_SERVERS_TEST,
            payload: expect.objectContaining({ t: 'byId', machineId: 'machine-1', directory: '/tmp', serverId: 'srv_1' }),
        }));
    });

    it('routes daemon mcpServers.preview through server-scoped machine rpc', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, builtIn: [], managed: [], detected: [] });
        const { machineMcpServersPreview } = await import('./machineMcpServers');

        const res = await machineMcpServersPreview(
            'machine-1',
            {
                directory: '/tmp',
                agentId: 'codex',
                selection: {
                    v: 1,
                    managedServersEnabled: false,
                    forceIncludeServerIds: ['server-a'],
                    forceExcludeServerIds: ['server-b'],
                },
            },
            { serverId: 'server-a' },
        );

        expect(res).toEqual({ ok: true, builtIn: [], managed: [], detected: [] });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
            payload: expect.objectContaining({
                machineId: 'machine-1',
                directory: '/tmp',
                agentId: 'codex',
                selection: expect.objectContaining({
                    managedServersEnabled: false,
                    forceIncludeServerIds: ['server-a'],
                    forceExcludeServerIds: ['server-b'],
                }),
            }),
        }));
    });
});
