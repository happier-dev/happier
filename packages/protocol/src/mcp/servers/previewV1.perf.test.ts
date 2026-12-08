import { describe, expect, it } from 'vitest';
import { projectManagedMcpSelectionV1 } from './previewV1.js';
import type { ResolveSessionCapabilitiesV1Result } from '../../reach/resolveSessionCapabilitiesV1.js';
import type { McpServerCatalogEntryV1, McpServerRuleV1 } from './settingsV1.js';

describe('projectManagedMcpSelectionV1 cost contracts (CM-B10)', () => {
  it('groups bindings by serverId once in O(S+B) instead of O(S*B)', () => {
    const serverCount = 25;
    const bindingsPerServer = 3;
    const totalBindings = serverCount * bindingsPerServer;

    const servers: McpServerCatalogEntryV1[] = Array.from({ length: serverCount }, (_, i) => ({
      id: `srv-${i}`,
      name: `server_${i}`,
      transport: 'stdio',
      stdio: { command: 'echo', args: [] },
      env: {},
      createdAt: 1,
      updatedAt: 1,
    }));

    let serverIdReads = 0;
    const bindings: McpServerRuleV1[] = [];
    for (let i = 0; i < serverCount; i += 1) {
      for (let j = 0; j < bindingsPerServer; j += 1) {
        const raw: McpServerRuleV1 = {
          id: `rule-${i}-${j}`,
          serverId: `srv-${i}`,
          enabled: j === 0,
          target: { t: 'allMachines' },
          createdAt: 1,
          updatedAt: 1,
        };
        bindings.push(new Proxy(raw, {
          get(target, prop, receiver) {
            if (prop === 'serverId') serverIdReads += 1;
            return Reflect.get(target, prop, receiver);
          },
        }));
      }
    }

    const result: ResolveSessionCapabilitiesV1Result = {
      mcp: {
        strictMode: false,
        items: servers.map((server, i) => ({
          id: server.id,
          name: server.name,
          selected: true,
          selectable: true,
          reason: 'rule_on',
          decidedBy: { ruleId: `rule-${i}-0`, target: 'allMachines' },
          effectiveConfig: server,
        })),
      },
      skills: { items: [] },
    };

    const projection = projectManagedMcpSelectionV1(result, {
      settings: { v: 1, strictMode: false, servers, bindings },
      context: { machineId: 'm-1', agentId: 'codex' },
    });

    expect(Object.keys(projection.itemsByName)).toHaveLength(serverCount);
    // O(S+B): each binding's serverId is read once during grouping (75), not S*B (1875).
    expect(serverIdReads).toBe(totalBindings);
  });
});
