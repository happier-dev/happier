import { describe, expect, it, vi } from 'vitest';
import { applyMcpServerCatalogMutationV1, commitMcpServerCatalogMutationV1, McpServerCatalogMutationV1Schema } from './serverCatalogV1.js';
import { McpServerCatalogV1Schema, projectStoredMcpServerCatalogV1 } from './serverRowsV1.js';
import { McpServerCatalogEntryV1Schema, type McpServerCatalogEntryV1, type McpServerRuleV1 } from './settingsV1.js';
import { materializeMcpServerImportV1 } from './import/mcpServerImportV1.js';
import { parseMcpServerImportV1 } from './import/parseMcpServerImportV1.js';
import * as valueRefV1 from '../../valueRefs/valueRefV1.js';

function makeServer(index: number, withSecret = false): McpServerCatalogEntryV1 {
  return {
    id: `srv-${index}`,
    name: `server_${index}`,
    transport: 'stdio',
    stdio: { command: 'echo', args: [`arg-${index}`] },
    env: withSecret ? { TOKEN: { t: 'savedSecret', secretId: `happier:personal-secret:v1:sec_${index}` } } : {},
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

describe('serverCatalogV1 cost contracts (CM2-S4, CM2-S7)', () => {
  it('parses McpServerCatalogMutationV1Schema once (not twice) in commitMcpServerCatalogMutationV1', async () => {
    const catalog = { v: 1 as const, servers: [makeServer(0)], bindings: [] };
    const spy = vi.spyOn(McpServerCatalogMutationV1Schema, 'parse');
    try {
      const res = await commitMcpServerCatalogMutationV1({
        catalog,
        revision: 1,
        change: { kind: 'server-update', entry: { ...makeServer(0), title: 'Updated' } },
        scope: null,
        writeCatalog: async () => ({ status: 'updated', revision: 2, cursor: 2 }),
      });
      expect(res).toMatchObject({ status: 'updated', revision: 2 });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('inlines tools-snapshot in applyMcpServerCatalogMutationV1 without recursive re-parse', () => {
    const catalog = { v: 1 as const, servers: [makeServer(0)], bindings: [] };
    const catalogSpy = vi.spyOn(McpServerCatalogV1Schema, 'parse');
    const mutationSpy = vi.spyOn(McpServerCatalogMutationV1Schema, 'parse');
    try {
      const next = applyMcpServerCatalogMutationV1(catalog, {
        kind: 'tools-snapshot',
        serverId: 'srv-0',
        snapshot: { checkedAt: 10, machineId: 'm-1', tools: [{ name: 'ping', tokens: 12 }] },
      }, { nowMs: 100, newId: () => 'id-1' });
      expect(next.servers[0]?.toolsSnapshot?.tools).toHaveLength(1);
      // 2 catalog parses (1 input + 1 output, was 4) and 1 mutation parse (was 2).
      expect(catalogSpy).toHaveBeenCalledTimes(2);
      expect(mutationSpy).toHaveBeenCalledTimes(1);
    } finally {
      catalogSpy.mockRestore();
      mutationSpy.mockRestore();
    }
  });

  it('indexes serverIds and bindings in O(S + B) for rules-change in apply + commit', async () => {
    const S = 30;
    const K = 20;
    const B = 60;
    let serverIdReads = 0;
    let bindingServerIdReads = 0;

    const servers = Array.from({ length: S }, (_, i) => {
      const base = makeServer(i);
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === 'id') serverIdReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });
    const bindings = Array.from({ length: B }, (_, i) => {
      const base: McpServerRuleV1 = {
        ...makeBinding(i, `srv-${i % S}`),
        target: i < S ? { t: 'allMachines' } : { t: 'machine', machineId: `m-${Math.floor(i / S)}` },
      };
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === 'serverId') bindingServerIdReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const targetServerIds = Array.from({ length: K }, (_, i) => `srv-${S - 1 - i}`);
    const res = await commitMcpServerCatalogMutationV1({
      catalog: { v: 1, servers, bindings },
      revision: 1,
      change: { kind: 'rules-change', serverIds: targetServerIds, change: { kind: 'write', write: { place: { t: 'allMachines' }, state: 'on' } } },
      scope: null,
      ctx: { nowMs: 100, newId: () => `new-${Math.random()}` },
      writeCatalog: async () => ({ status: 'updated', revision: 2, cursor: 2 }),
    });
    expect(res).toMatchObject({ status: 'updated', revision: 2 });
    // Before: K*S (~600) server.id reads + 3*K*B (~3600) binding.serverId reads.
    // After: O(S) server.id reads (input parse + index + output parse) and O(B) binding.serverId reads.
    expect(serverIdReads).toBeLessThan(S * 5);
    expect(bindingServerIdReads).toBeLessThan(B * 5);
  });
});

describe('serverRowsV1 cost contracts (CM2-S8)', () => {
  it('groups bindings in O(B) and computes saved secret refs once in projectStoredMcpServerCatalogV1', () => {
    const S = 20;
    const B = 40;
    const servers = Array.from({ length: S }, (_, i) => makeServer(i, true));
    const bindings = Array.from({ length: B }, (_, i) => makeBinding(i, `srv-${i % S}`));
    const valueRefSpy = vi.spyOn(valueRefV1, 'listValueRefSavedSecretRefsV1');
    try {
      const result = projectStoredMcpServerCatalogV1({ v: 1, servers, bindings });
      expect(result.status).toBe('opened');
      // Each of the S=20 servers has 1 ValueRef.
      // Before: called 2*S + S = 3*S (60) times (plus B=40 dead empty calls).
      // After: called 1*S (20) times — single pass over catalog!
      expect(valueRefSpy).toHaveBeenCalledTimes(S);
    } finally {
      valueRefSpy.mockRestore();
    }
  });
});

describe('mcpServerImportV1 cost contracts (CM2-S10)', () => {
  it('selects drafts once and validates entries N times (not 2N) when movedSecrets is empty', async () => {
    const existingCount = 15;
    let transportReads = 0;
    const existingServers = Array.from({ length: existingCount }, (_, i) => {
      const base = makeServer(i);
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === 'transport') transportReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const N = 5;
    const parsed = parseMcpServerImportV1(JSON.stringify({
      mcpServers: Object.fromEntries(Array.from({ length: N }, (_, i) => [
        `imported_${i}`,
        { command: 'npx', args: ['-y', `pkg-${i}`] },
      ])),
    }));

    const entryParseSpy = vi.spyOn(McpServerCatalogEntryV1Schema, 'parse');
    try {
      const result = await materializeMcpServerImportV1({
        parsed,
        catalog: { servers: existingServers },
        nowMs: 1000,
        newId: () => `id-${Math.random()}`,
        createSecret: async () => { throw new Error('unused'); },
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.entries).toHaveLength(N);
      // selectDrafts called once (1 transport read per existing server, was 2).
      expect(transportReads).toBe(existingCount);
      // McpServerCatalogEntryV1Schema.parse called N times (was 2N).
      expect(entryParseSpy).toHaveBeenCalledTimes(N);
    } finally {
      entryParseSpy.mockRestore();
    }
  });
});
