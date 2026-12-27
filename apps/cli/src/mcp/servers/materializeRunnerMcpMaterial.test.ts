import { access, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveRunnerMcpMaterialV1 } from '@happier-dev/protocol/ephemeralRunner/runnerMcpMaterial';
import { McpServersSettingsV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { connectRemoteMcpClient, createRemoteMcpOutputRedaction, RemoteBridgeConfigSchema } from '@/mcp/bridges/connectRemoteMcpClient';
import { createEphemeralRunnerLocalState } from '@/ephemeralRunner/localState';
import { materializeRunnerMcpMaterial } from './materializeRunnerMcpMaterial';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('materializeRunnerMcpMaterial', () => {
  it('sends the reviewed URL and the bound Session header on the first MCP request', async () => {
    const parentDirectory = await mkdtemp(join(tmpdir(), 'happier-runner-mcp-request-'));
    roots.push(parentDirectory);
    const requests: Array<{ url: string | undefined; session: string | string[] | undefined }> = [];
    const server = createServer((request, response) => {
      requests.push({ url: request.url, session: request.headers['x-happier-session'] });
      response.writeHead(403).end();
    });
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP test endpoint');
      const settings = McpServersSettingsV1Schema.parse({
        servers: [{
          id: 'remote', name: 'remote', transport: 'http', env: {}, createdAt: 1, updatedAt: 2,
          remote: {
            url: `http://127.0.0.1:${address.port}/mcp`,
            urlTemplate: { t: 'template', template: `http://127.0.0.1:${address.port}/mcp?token={token}`,
              vars: { token: { t: 'savedSecret', secretId: 'token' } } },
            headers: { 'X-Happier-Session': { t: 'sessionAttested', field: 'sessionId' } },
          },
        }],
        bindings: [{ id: 'all', serverId: 'remote', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 2 }],
      });
      const reviewed = resolveRunnerMcpMaterialV1({
        settings, agentId: 'claude', agentAcceptsUserMcp: true,
        resolveSavedSecret: id => id === 'token' ? { value: 'reviewed-token', revision: 3 } : null,
      });
      if (!reviewed.ok) throw new Error(reviewed.reason);
      const configs = await materializeRunnerMcpMaterial({
        material: reviewed.material, directory: parentDirectory, sessionId: 'bound-session',
        processEnv: {}, tmpDir: parentDirectory,
      });
      const sidecarPath = configs.remote?.env?.HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE;
      if (!sidecarPath) throw new Error('Expected MCP sidecar');
      const config = RemoteBridgeConfigSchema.parse(JSON.parse(await readFile(sidecarPath, 'utf8')));
      await expect(connectRemoteMcpClient(config, createRemoteMcpOutputRedaction(config))).rejects.toThrow();
      expect(requests[0]).toEqual({ url: '/mcp?token=reviewed-token', session: 'bound-session' });
    } finally {
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });

  it('keeps remote credentials in an activation-local sealed sidecar and removes them with Runner custody', async () => {
    const parentDirectory = await mkdtemp(join(tmpdir(), 'happier-runner-mcp-test-'));
    roots.push(parentDirectory);
    const state = await createEphemeralRunnerLocalState({
      activationId: 'activation-mcp',
      parentDirectory,
      baseEnvironment: {},
    });

    const materialized = await materializeRunnerMcpMaterial({
      material: {
        v: 1,
        strictMode: true,
        capabilitySelection: { mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: [] } },
        servers: [{
          serverId: 'remote', serverRevision: 2, bindingId: 'all', bindingRevision: 4,
          savedSecretRevisions: [],
          config: {
            id: 'remote', name: 'remote', transport: 'http',
            remote: {
              url: 'https://mcp.example.test',
              headers: { Authorization: { t: 'literal', v: 'Bearer activation-secret' } },
            },
            env: {}, createdAt: 1, updatedAt: 2,
          },
        }],
      },
      directory: '/workspace',
      sessionId: 'bound-session',
      processEnv: state.environment,
      tmpDir: join(state.homeDirectory, 'tmp'),
    });

    const runtimeConfig = materialized.remote;
    expect(runtimeConfig).toBeDefined();
    expect(JSON.stringify(runtimeConfig)).not.toContain('activation-secret');
    const sidecarPath = runtimeConfig?.env?.HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE;
    expect(sidecarPath).toEqual(expect.stringContaining(state.homeDirectory));
    expect(await readFile(sidecarPath!, 'utf8')).toContain('activation-secret');
    if (process.platform !== 'win32') {
      expect((await stat(sidecarPath!)).mode & 0o777).toBe(0o600);
    }

    await state.dispose();
    await expect(access(sidecarPath!)).rejects.toBeDefined();
  });
});
