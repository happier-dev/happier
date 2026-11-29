import { describe, expect, it, vi } from 'vitest';

const { lazyZodSchemaCalls } = vi.hoisted(() => ({ lazyZodSchemaCalls: { count: 0 } }));
vi.mock('../../lazyZodSchema.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lazyZodSchema.js')>();
  return {
    ...actual,
    lazyZodSchema: (...args: Parameters<typeof actual.lazyZodSchema>) => {
      lazyZodSchemaCalls.count += 1;
      return actual.lazyZodSchema(...args);
    },
  };
});

import { createMcpServerActionExecuteV1, MCP_SERVER_ACTION_INPUT_SCHEMAS_V1 } from './serverActionsV1.js';
import type { McpServerCatalogSnapshotV1 } from './catalogSchemasV1.js';
import type { McpServerCatalogEntryV1, McpServerRuleV1 } from './settingsV1.js';

const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

function makeServer(index: number): McpServerCatalogEntryV1 {
  return {
    id: `srv-${index}`,
    name: `server_${index}`,
    transport: 'stdio',
    stdio: { command: 'echo', args: [] },
    env: {},
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeBinding(index: number, serverId: string): McpServerRuleV1 {
  return {
    id: `rule-${index}`,
    serverId,
    enabled: true,
    target: { t: 'allMachines' },
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeReadySnapshot(servers: McpServerCatalogEntryV1[], bindings: McpServerRuleV1[], revision = 1): McpServerCatalogSnapshotV1 {
  return {
    status: 'ready',
    authority: 'active',
    revision,
    catalog: { v: 1, servers, bindings },
    diagnostics: [],
  };
}

describe('serverActionsV1 cost contracts (CM-B9)', () => {
  it('hoists mcpServerRuleProjection instead of cloning McpServerRuleV1Schema per binding row', async () => {
    const servers = [makeServer(0)];
    const bindings = Array.from({ length: 20 }, (_, i) => makeBinding(i, 'srv-0'));
    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => makeReadySnapshot(servers, bindings),
      mutate: async () => { throw new Error('unused'); },
      machine: async () => { throw new Error('unused'); },
    });

    const before = lazyZodSchemaCalls.count;
    const first = await execute({ actionId: 'mcp.servers.list', input: {}, context });
    expect(first.ok).toBe(true);
    const second = await execute({ actionId: 'mcp.servers.list', input: {}, context });
    expect(second.ok).toBe(true);
    // Hoisted at module top-level: 0 lazyZodSchema allocations per list call (was N=20 per call).
    expect(lazyZodSchemaCalls.count - before).toBe(0);
  });

  it('overlaps readCatalog and readPluginItems in mcp.servers.list', async () => {
    let releaseCatalog!: () => void;
    const catalogGate = new Promise<void>(resolve => { releaseCatalog = resolve; });
    let pluginItemsStarted = false;

    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => {
        await catalogGate;
        return makeReadySnapshot([makeServer(0)], []);
      },
      readPluginItems: async () => {
        pluginItemsStarted = true;
        return [];
      },
      mutate: async () => { throw new Error('unused'); },
      machine: async () => { throw new Error('unused'); },
    });

    const pending = execute({ actionId: 'mcp.servers.list', input: {}, context });
    await Promise.resolve();
    expect(pluginItemsStarted).toBe(true);
    releaseCatalog();
    const res = await pending;
    expect(res.ok).toBe(true);
  });

  it('overlaps readCatalog and readToolAgentFacts in mcp.servers.tools.list', async () => {
    let releaseCatalog!: () => void;
    const catalogGate = new Promise<void>(resolve => { releaseCatalog = resolve; });
    let agentFactsStarted = false;

    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => {
        await catalogGate;
        return makeReadySnapshot([makeServer(0)], []);
      },
      readToolAgentFacts: async () => {
        agentFactsStarted = true;
        return { agents: [] };
      },
      mutate: async () => { throw new Error('unused'); },
      machine: async () => { throw new Error('unused'); },
    });

    const pending = execute({ actionId: 'mcp.servers.tools.list', input: { serverId: 'srv-0' }, context });
    await Promise.resolve();
    expect(agentFactsStarted).toBe(true);
    releaseCatalog();
    const res = await pending;
    expect(res.ok).toBe(true);
  });

  it('parses input once (not twice) in mcp.servers.import and mcp.found.adopt', async () => {
    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => makeReadySnapshot([], []),
      mutate: async () => ({ status: 'updated', revision: 2, cursor: 2 }),
      machine: async () => { throw new Error('unused'); },
    });

    const importSpy = vi.spyOn(MCP_SERVER_ACTION_INPUT_SCHEMAS_V1['mcp.servers.import'], 'parse');
    const adoptSpy = vi.spyOn(MCP_SERVER_ACTION_INPUT_SCHEMAS_V1['mcp.found.adopt'], 'parse');
    try {
      const importRes = await execute({
        actionId: 'mcp.servers.import',
        input: { source: { kind: 'paste', text: '{"mcpServers":{"demo":{"command":"echo"}}}' }, dryRun: true },
        context,
      });
      expect(importRes.ok).toBe(true);
      expect(importSpy).toHaveBeenCalledTimes(1);

      const adoptRes = await execute({
        actionId: 'mcp.found.adopt',
        input: { machineId: 'm-1', items: [] },
        context,
      });
      expect(adoptRes.ok).toBe(true);
      expect(adoptSpy).toHaveBeenCalledTimes(1);
    } finally {
      importSpy.mockRestore();
      adoptSpy.mockRestore();
    }
  });

  it('indexes snapshot.catalog.servers once in O(M+N) during mcp.rules.set', async () => {
    let idReads = 0;
    let nameReads = 0;
    const serverCount = 30;
    const itemCount = 20;
    const servers = Array.from({ length: serverCount }, (_, i) => {
      const base = makeServer(i);
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === 'id') idReads += 1;
          if (prop === 'name') nameReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => makeReadySnapshot(servers, []),
      mutate: async () => ({ status: 'updated', revision: 2, cursor: 2, items: [] }),
      machine: async () => { throw new Error('unused'); },
    });

    const items = Array.from({ length: itemCount }, (_, i) => ({ name: `server_${serverCount - 1 - i}` }));
    const res = await execute({
      actionId: 'mcp.rules.set',
      input: {
        items,
        change: { kind: 'write', write: { place: { t: 'allMachines' }, state: 'on' } },
      },
      context,
    });

    expect(res.ok).toBe(true);
    // Single pass over N=30 servers reads id and name once per server (not O(M*N)=600).
    expect(idReads).toBeLessThanOrEqual(serverCount * 2);
    expect(nameReads).toBeLessThanOrEqual(serverCount);
  });
});

describe('serverActionsV1 cost contracts (CM2-S4, CM2-S9)', () => {
  it('passes already-read snapshot into registryEntry in mcp.servers.update (readCatalog 2->1) and overlaps registry awaits', async () => {
    let readCatalogCalls = 0;
    let releaseSources!: () => void;
    const sourcesGate = new Promise<void>(resolve => { releaseSources = resolve; });
    let itemsReadStarted = false;

    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => {
        readCatalogCalls += 1;
        return makeReadySnapshot([makeServer(0)], [], 5);
      },
      registryActionExecute: async ({ actionId }) => {
        if (actionId === 'registries.sources.list') {
          await sourcesGate;
          return {
            sources: [{
              id: 'official',
              title: 'Official',
              kinds: ['mcpServer'],
              format: 'mcp-registry',
              url: 'https://registry.example.test',
              enabled: true,
              addedAt: 1,
              origin: { kind: 'built_in' },
              removable: false,
            }],
          };
        }
        if (actionId === 'registries.items.read') {
          itemsReadStarted = true;
          return {
            item: {
              summary: {
                kind: 'mcpServer',
                sourceId: 'official',
                itemId: 'com.example/demo',
                version: '1.0.0',
                title: 'Demo',
              },
              payload: {
                kind: 'mcpServer',
                server: {
                  name: 'com.example/demo',
                  description: 'Demo',
                  version: '1.0.0',
                  status: 'active',
                  packages: [],
                  remotes: [{ transport: 'streamable-http', url: 'https://demo.example.test/mcp', inputs: [] }],
                },
              },
              fetchedAt: 1,
            },
          };
        }
        throw new Error(`Unexpected registry action: ${actionId}`);
      },
      mutate: async () => ({ status: 'updated', revision: 6, cursor: 6 }),
      machine: async () => { throw new Error('unused'); },
    });

    const pending = execute({
      actionId: 'mcp.servers.update',
      input: {
        expectedRevision: 5,
        serverId: 'srv-0',
        from: { registry: { sourceId: 'official', itemId: 'com.example/demo', version: '1.0.0' } },
      },
      context,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(itemsReadStarted).toBe(true);
    releaseSources();
    const res = await pending;
    expect(res.ok).toBe(true);
    expect(readCatalogCalls).toBe(1);
  });

  it('overlaps readCatalog and resolveAdministrationMachine in non-plugin mcp.servers.signIn.start', async () => {
    let releaseCatalog!: () => void;
    const catalogGate = new Promise<void>(resolve => { releaseCatalog = resolve; });
    let resolveMachineStarted = false;

    const remoteServer: McpServerCatalogEntryV1 = {
      id: 'srv-oauth',
      name: 'srv_oauth',
      transport: 'http',
      remote: { url: 'https://oauth.example.test/mcp', headers: {}, auth: { kind: 'oauth' } },
      env: {},
      createdAt: 1,
      updatedAt: 1,
    };

    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => {
        await catalogGate;
        return makeReadySnapshot([remoteServer], [], 2);
      },
      resolveAdministrationMachine: async () => {
        resolveMachineStarted = true;
        return null;
      },
      mutate: async () => { throw new Error('unused'); },
      machine: async () => { throw new Error('unused'); },
    });

    const pending = execute({
      actionId: 'mcp.servers.signIn.start',
      input: { serverId: 'srv-oauth' },
      context,
    });
    await Promise.resolve();
    expect(resolveMachineStarted).toBe(true);
    releaseCatalog();
    const res = await pending;
    expect(res).toMatchObject({ ok: false, errorCode: 'no_machine_online' });
  });

  it('parses each server, plugin item, and binding once (not twice) in mcp.servers.list', async () => {
    const { McpPluginItemMetadataV1Schema } = await import('./settingsV1.js');
    const servers = Array.from({ length: 10 }, (_, i) => makeServer(i));
    const bindings = Array.from({ length: 10 }, (_, i) => makeBinding(i, `srv-${i}`));
    const pluginItems = Array.from({ length: 5 }, (_, i) => ({
      id: `plugin:com.example.p${i}/srv`,
      name: `plugin_p${i}`,
      transport: 'http' as const,
      source: { kind: 'plugin' as const, pluginId: `com.example.p${i}`, pluginName: `Plugin ${i}` },
    }));

    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => makeReadySnapshot(servers, bindings),
      readPluginItems: async () => pluginItems,
      mutate: async () => { throw new Error('unused'); },
      machine: async () => { throw new Error('unused'); },
    });

    const pluginParseSpy = vi.spyOn(McpPluginItemMetadataV1Schema, 'parse');
    try {
      const res = await execute({ actionId: 'mcp.servers.list', input: {}, context });
      expect(res.ok).toBe(true);
      // Plugin items are validated once by the output schema at line 599, not pre-parsed via McpPluginItemMetadataV1Schema.parse.
      expect(pluginParseSpy).toHaveBeenCalledTimes(0);
    } finally {
      pluginParseSpy.mockRestore();
    }
  });

  it('parses secrets.create output once (not twice) during mcp.servers.import', async () => {
    const { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } = await import('../../account/settings/personalSavedSecretActionsV1.js');
    const execute = createMcpServerActionExecuteV1({
      readCatalog: async () => makeReadySnapshot([], [], 1),
      personalSavedSecretActionExecute: async () => ({
        secretId: 'sec-1',
        secretRef: 'happier:personal-secret:v1:sec-1',
      }),
      mutate: async () => ({ status: 'updated', revision: 2, cursor: 2 }),
      machine: async () => { throw new Error('unused'); },
    });

    const secretParseSpy = vi.spyOn(PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'], 'parse');
    try {
      const res = await execute({
        actionId: 'mcp.servers.import',
        input: {
          source: { kind: 'paste', text: '{"mcpServers":{"demo":{"command":"echo","env":{"API_KEY":"secret-val"}}}}' },
          dryRun: false,
          values: { 'demo:env:API_KEY': { t: 'saveSecret', name: 'Demo API Key' } },
        },
        context,
      });
      expect(res.ok).toBe(true);
      // Only materializeMcpServerImportV1 parses the secrets.create output (1 time, was 2).
      expect(secretParseSpy).toHaveBeenCalledTimes(1);
    } finally {
      secretParseSpy.mockRestore();
    }
  });
});
