import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createMemoryProcessBoundary } from './processMemoryIndexer.testkit';

const directory = await mkdtemp(join(tmpdir(), 'happier-memory-endpoint-worker-'));
const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
env.patch({ HAPPIER_HOME_DIR: join(directory, 'home'), HAPPIER_SERVER_URL: 'https://home.test', HAPPIER_WEBAPP_URL: 'https://home.test' });
(await import('@/configuration')).reloadConfiguration();
afterAll(async () => {
  env.restore();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

// Load the real registry and worker graph outside the scenario's deadline.
await import('@/plugins/testkit/admittedRuntime');
await import('./memoryWorker');
await import('./memoryIndexerServiceEntry');
await import('@/api/session/external/leases/createExternalSessionObservationDaemonProjection');

const pluginId = 'acme.server-agent';
const agentId = `${pluginId}/reader`;

describe('Memory of an Agent that keeps its conversations behind its own server', () => {
  it('finds the conversations it has and one started later in another window', async () => {
    const { configuration } = await import('@/configuration');
    const priorDaemon = configuration.isDaemonProcess;
    Object.assign(configuration, { isDaemonProcess: true });
    const boundary = createMemoryProcessBoundary();
    const processChannel = await import('@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessChannel');
    vi.spyOn(processChannel, 'spawnBackgroundServiceProcessChannel').mockImplementation(boundary.spawnChannel);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'account', connectedServicesV2: [] } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === '/v2/sessions') return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      throw new Error(`Unexpected endpoint worker HTTP path: ${path}`);
    });
    const conversations = new Map([['first', 'quartz said before Memory started']]);
    const startedAtMs = Date.now();
    const server = createServer((request, response) => {
      const id = request.url?.split('/')[2];
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(id
        ? { items: [{ id: `${id}-row`, createdAtMs: startedAtMs, messageRole: 'user', userProjection: 'source_fact',
          raw: { role: 'user', content: { type: 'text', text: conversations.get(id) } } }], nextCursor: null }
        : { candidates: [...conversations.keys()].map(remoteSessionId => ({ remoteSessionId, updatedAtMs: startedAtMs })), nextCursor: null }));
    });
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const store = join(directory, 'agent-data', 'store.db');
    await mkdir(join(directory, 'agent-data'));
    const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
    const { createAuthoredAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
    const { createExternalSessionObservationDaemonProjection } = await import('@/api/session/external/leases/createExternalSessionObservationDaemonProjection');
    const { writeMemorySettingsToDisk } = await import('@/settings/memorySettings');
    const { startMemoryWorker } = await import('./memoryWorker');
    const { openDeepIndexReader } = await import('./deepIndex/deepIndexDb');
    const { resolveMemoryIndexPaths } = await import('./memoryIndexPaths');
    let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    let worker: Awaited<ReturnType<typeof startMemoryWorker>> | undefined;
    const observation = createExternalSessionObservationDaemonProjection({
      publishField: async () => { throw new Error('Indexing must not make a Happier Session'); },
    });
    try {
      runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { agents: [{
          id: 'reader', title: 'Server Agent', capabilities: { surfaces: ['externalSessions'] },
          surfaces: { externalSession: { sources: [{ sourceKind: 'serverAgent',
            schema: { fields: [{ kind: 'literal', name: 'kind', value: 'serverAgent' }] },
            key: { segments: [{ kind: 'literal', value: 'serverAgent' }] }, instances: [{ kind: 'default', constants: {} }],
          }] } },
        }] } }),
        files: { 'daemon.mjs': `
const ask = async (request, path) => {
  try {
    const response = await request.managedEndpointRead({ pathAndQuery: path });
    return { ok: true, value: await new Response(response.body).json() };
  } catch (error) { return { ok: false, code: 'agent_unavailable', message: String(error) }; }
};
export function activate(api) {
  api.agents.registerExternalSessions('reader', {
    resolveManagedEndpointService() { return { id: 'server', mode: { kind: 'attach', baseUrl: ${JSON.stringify(baseUrl)} } }; },
    async resolveSource({ source }) { return { ok: true, value: { source, accountingSource: { resourceKey: 'server-agent',
      changeObservation: 'observe_resource', watchFileChanges: { files: [${JSON.stringify(store)}, ${JSON.stringify(`${store}-wal`)}] } } } }; },
    async resolveLinkIdentity({ source, remoteSessionId }) { return { ok: true, value: { source, remoteSessionId, linkData: {} } }; },
    async resolveLinkedIdentity({ source, remoteSessionId, linkData }) { return { ok: true, value: { source, remoteSessionId, linkData } }; },
    listCandidates: request => ask(request, '/conversations'),
    pageTranscript: request => ask(request, '/conversations/' + request.remoteSessionId),
    async readAfterTranscript() { return { ok: true, value: { outcome: 'already_current' } }; },
  });
}` },
      }] });
      expect(runtime.registry.agentRuntimesByAgentId.get(agentId)?.externalSessions,
        JSON.stringify(runtime.registry.pluginDiagnosticsByPluginId[pluginId])).toBeTruthy();
      await writeMemorySettingsToDisk({ v: 1, enabled: true, indexMode: 'deep', backfillPolicy: 'all_history',
        coveragePolicy: { type: 'full' }, deep: { minChunkMessages: 1 }, embeddings: { mode: 'disabled' }, worker: { tickIntervalMs: 500 },
        conversationSearch: { indexExternal: { enabled: true, agents: [agentId] } } });
      worker = await startMemoryWorker({ credentials: { token: 'fixture', encryption: null }, machineId: 'machine' });
      worker.attachExternalObservation!(observation);
      const found = (query: string) => {
        const reader = openDeepIndexReader({ dbPath: resolveMemoryIndexPaths().deepDbPath });
        try { return reader.search({ query, scope: { type: 'global' }, maxResults: 5, includeExternal: true }).map(hit => hit.source); }
        finally { reader.close(); }
      };
      const source = { type: 'external_transcript', agentId, sourceKey: 'serverAgent' };
      await vi.waitFor(() => expect(worker!.getIndexSources!()).toContainEqual({ source, state: 'ready' }), { timeout: 20_000 });
      expect(found('quartz')).toEqual([{ ...source, nativeSessionId: 'first' }]);

      // Another window of the Agent writes the store they share. Nothing asks Memory to look.
      conversations.set('second', 'topaz said in another window');
      await writeFile(`${store}-wal`, 'written');
      await vi.waitFor(() => expect(found('topaz')).toEqual([{ ...source, nativeSessionId: 'second' }]), { timeout: 20_000 });
    } finally {
      await worker?.stop();
      await observation.dispose();
      await runtime?.dispose();
      await pluginReloadController.shutdown();
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      Object.assign(configuration, { isDaemonProcess: priorDaemon });
      vi.restoreAllMocks();
    }
  }, 60_000);
});
