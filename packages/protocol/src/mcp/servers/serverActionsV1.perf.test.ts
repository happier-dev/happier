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
