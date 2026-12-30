import '@happier-dev/protocol/workflows/workflowV1';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExternalSessionsCandidatesListResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-opencode/manifest';

import { registerMachineExternalSessionsRpcHandlers } from '@/api/machine/rpcHandlers.externalSessions';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));

vi.mock('node:fs', async (original) =>
    createBundledPluginPublicationFsFixture(await original<typeof import('node:fs')>()));
vi.mock('@/persistence', async (original) => ({
    ...await original<typeof import('@/persistence')>(),
    readStoredCredentials: async () => ({ token: 'fixture-token', encryption: null }),
}));
// Browse result annotations consult the Happier server. Keep that HTTP boundary
// empty while the OpenCode wire requests use the real supervised transport.
vi.mock('@/session/transport/http/sessionsHttp', async (original) => ({
    ...await original<typeof import('@/session/transport/http/sessionsHttp')>(),
    lookupSessionsByTags: async ({ tags }: { tags: readonly string[] }) => ({ state: 'available', tags, sessions: [] }),
}));

it.each(['HTTP 503', 'connection closed before HTTP'] as const)('reports an attached OpenCode outage (%s) through Browse history and lists the conversation on Retry', async (outage) => {
    let healthy = false;
    const paths: string[] = [];
    const directory = '/repo';
    const proxy = createServer((request, response) => {
        const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
        paths.push(path);
        response.setHeader('content-type', 'application/json');
        if (!healthy && outage === 'connection closed before HTTP') {
            request.socket.destroy();
        } else if (!healthy && (path === '/api/info' || path === '/api/health')) {
            response.writeHead(503).end('private proxy diagnostics');
        } else if (healthy && path === '/api/info') {
            response.end(JSON.stringify({ version: '2.6.7', pid: 123, urls: [], paths: {} }));
        } else if (healthy && path === '/api/session') {
            response.end(JSON.stringify({
                data: [{ id: 'existing', time: { created: 1, updated: 2 }, location: { directory } }],
            }));
        } else {
            response.writeHead(404).end();
        }
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
    try {
        const address = proxy.address();
        if (!address || typeof address === 'string') throw new Error('Missing fixture port');
        const baseUrl = 'http://127.0.0.1:' + address.port;
        runtime = await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            runtimeOptions: {
                contributes: createResolvedContributionRegistry(resolveBuiltInContributions()),
                pluginIds: [PLUGIN_MANIFEST.id],
                accountSettingsRecordAdapter: {
                    bindOperation: async () => ({
                        readRecord: async () => ({
                            status: 'present', revision: 1, values: { opencodeServerBaseUrl: baseUrl },
                        }),
                        writeRecord: async () => { throw new Error('Browse must only read Account settings'); },
                    }),
                },
            },
        });
        const machineId = 'fixture-machine';
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain' });
        registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager: rpc });
        const browse = async () => ExternalSessionsCandidatesListResponseSchema.parse(await rpc.handleRequest({
            method: machineId + ':' + RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST,
            timeoutMs: null,
            params: { machineId, agentId: 'opencode', source: { kind: 'opencodeServer', baseUrl: baseUrl + '/' }, limit: 10 },
        }));

        const refusal = await browse();
        expect(paths).toEqual(outage === 'HTTP 503'
            ? ['/api/info', '/global/health', '/api/health']
            : ['/api/info', '/global/health']);
        expect(refusal).toEqual({
            ok: false, errorCode: 'agent_error', error: 'opencode_managed_server_unhealthy', retryable: true,
        });

        healthy = true;
        await expect(browse()).resolves.toMatchObject({ ok: true, candidates: [{ remoteSessionId: 'existing' }] });
    } finally {
        await registration?.dispose();
        await runtime?.dispose();
        await new Promise<void>(resolve => { proxy.close(() => resolve()); proxy.closeAllConnections(); });
    }
}, 60_000);
