import { describe, expect, it, vi } from 'vitest';
import {
  DaemonContributionRegistryProjectionDescribeResponseSchema,
  PluginProjectionV2Schema,
} from '../../daemon/contributionRegistryProjection.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { formatQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { createWorkflowMaterializationHostV1 } from './workflowMaterializationHost.js';

function makeAgentEntry(pluginId: string, localId: string) {
  return {
    id: `${pluginId}/${localId}`,
    identity: { pluginId, localId },
    title: localId,
    capabilities: {
      sessions: { open: ['create' as const], delivery: ['newTurn' as const], cancel: true },
    },
  };
}

describe('createWorkflowMaterializationHostV1 targeted capabilities.detect scope', () => {
  it('probes only the referenced Agent with readinessOnly instead of the full Machine roster', async () => {
    const detectRequests: Array<{ requests?: Array<{ id: string; params?: Record<string, unknown> }> }> = [];
    const describeSelections: unknown[] = [];
    const agentsById: Record<string, ReturnType<typeof makeAgentEntry>> = {};
    for (let i = 0; i < 8; i += 1) {
      const id = `acme.agent-${i}/agent`;
      agentsById[id] = makeAgentEntry(`acme.agent-${i}`, 'agent');
    }

    const host = createWorkflowMaterializationHostV1({
      serverId: 'srv-1',
      readAuthorizedSession: async () => null,
      isHomeEquivalent: () => true,
      readRoleSelection: async () => ({}),
      readLaunchProfile: async () => null,
      readWorkflowDefinition: async () => null,
      callMachineAction: async ({ method, request }) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          describeSelections.push((request as { selection?: unknown })?.selection);
          return {
            protocolVersion: 1,
            projection: {
              v: 2,
              generation: 1,
              agentsById,
              actionsById: {},
              familiesById: {},
            },
          };
        }
        if (method === RPC_METHODS.CAPABILITIES_DETECT) {
          const req = request as { requests?: Array<{ id: string; params?: Record<string, unknown> }> };
          detectRequests.push(req);
          const results: Record<string, unknown> = {};
          for (const item of req.requests ?? []) {
            if (item.id === 'tool.executionRuns') {
              results[item.id] = {
                ok: true,
                data: {
                  available: true,
                  features: { detachedScope: true },
                  backends: { 'acme.agent-2/agent': { available: true } },
                },
              };
            } else {
              results[item.id] = {
                ok: true,
                data: {
                  installed: true,
                  version: null,
                  latestVersion: null,
                  update: { supported: false, command: null },
                  signIn: { status: 'unknown', loginSupport: 'unsupported' },
                  platform: { supported: true },
                  install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
                  dependencies: [],
                },
              };
            }
          }
          return { protocolVersion: 1, results };
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });

    const materialization = await host({ machineId: 'machine-1', directory: '/repo' });
    const leaf = {
      kind: 'step' as const,
      executionTarget: { kind: 'detached_run' as const },
      selection: {
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent-2', localId: 'agent' } },
      },
    };
    const first = await materialization.effects.resolveTargetAvailability(leaf as never, { sessionIds: [] });
    const second = await materialization.effects.resolveTargetAvailability(leaf as never, { sessionIds: [] });
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(detectRequests).toHaveLength(1);
    const cliRequests = (detectRequests[0]?.requests ?? []).filter((r) => r.id.startsWith('cli.'));
    expect(cliRequests).toEqual([{ id: 'cli.acme.agent-2/agent', params: { includeVersion: false } }]);
    expect(describeSelections).toEqual(['agents']);
  });

  it('reuses admitted projection validation for deeply frozen immutable projection snapshots', () => {
    const frozenProjection = Object.freeze({
      v: 2 as const,
      generation: 1,
      installedPackagesById: Object.freeze({}),
      agentsById: Object.freeze({ 'acme.agent-0/agent': Object.freeze(makeAgentEntry('acme.agent-0', 'agent')) }),
      actionsById: Object.freeze({}),
      resourcesById: Object.freeze({}),
      settingsById: Object.freeze({}),
      familiesById: Object.freeze({}),
      diagnostics: Object.freeze([]),
    });
    const response = Object.freeze({ protocolVersion: 1 as const, projection: frozenProjection });
    const parseSpy = vi.spyOn(PluginProjectionV2Schema, 'safeParse');
    try {
      const first = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(response);
      const second = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(response);
      expect(first.projection.generation).toBe(1);
      expect(second.projection.generation).toBe(1);
      expect(parseSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
    }
  });
  it("narrows workflowMaterialization describe by actionPluginIds for qualified plugin actions and reuses its agentsById", async () => {
    const describeRequests: Array<Record<string, unknown>> = [];
    const host = createWorkflowMaterializationHostV1({
      serverId: "srv-1",
      readAuthorizedSession: async () => null,
      isHomeEquivalent: () => true,
      readRoleSelection: async () => ({}),
      readLaunchProfile: async () => null,
      readWorkflowDefinition: async () => null,
      readHostActionContract: async (actionId) => ({
        inputSchema: { type: "object", properties: { from: { const: actionId } } },
        outputSchema: { type: "object" },
      }),
      callMachineAction: async ({ method, request }) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          describeRequests.push(request as Record<string, unknown>);
          return {
            protocolVersion: 1,
            projection: {
              v: 2,
              generation: 1,
              agentsById: { "acme.agent-0/agent": makeAgentEntry("acme.agent-0", "agent") },
              actionsById: {},
              familiesById: {},
            },
          };
        }
        if (method === RPC_METHODS.CAPABILITIES_DETECT) {
          return {
            protocolVersion: 1,
            results: {
              "cli.acme.agent-0/agent": {
                ok: true,
                data: {
                  installed: true, version: null, latestVersion: null,
                  update: { supported: false, command: null },
                  signIn: { status: "unknown", loginSupport: "unsupported" },
                  platform: { supported: true },
                  install: { available: false, mode: "none", sizeBytes: null, guideUrl: null },
                  dependencies: [],
                },
              },
              "tool.executionRuns": {
                ok: true,
                data: { available: true, features: { detachedScope: true }, backends: { "acme.agent-0/agent": { available: true } } },
              },
            },
          };
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });
    const materialization = await host({ machineId: "machine-1", directory: "/repo" });
    await materialization.effects.readActionContract!(formatQualifiedPluginActionId({ pluginId: "acme.design", localId: "work/read" }));
    await materialization.effects.readActionContract!(formatQualifiedPluginActionId({ pluginId: "acme.design", localId: "panel/summary" }));
    const avail = await materialization.effects.resolveTargetAvailability({
      kind: "step",
      executionTarget: { kind: "detached_run" },
      selection: { agentTarget: { kind: "agent", identity: { pluginId: "acme.agent-0", localId: "agent" } } },
    } as never, { sessionIds: [] });
    expect(avail).toBe(true);
    expect(describeRequests).toEqual([
      { machineId: "machine-1", selection: "workflowMaterialization", actionPluginIds: ["acme.design"] },
    ]);
  });
  it("skips daemon plugin roster describe for built-in Actions that cannot exist in plugin actionsById", async () => {
    const describeRequests: Array<Record<string, unknown>> = [];
    const host = createWorkflowMaterializationHostV1({
      serverId: "srv-1",
      readAuthorizedSession: async () => null,
      isHomeEquivalent: () => true,
      readRoleSelection: async () => ({}),
      readLaunchProfile: async () => null,
      readWorkflowDefinition: async () => null,
      readHostActionContract: async (actionId) => ({
        inputSchema: { type: "object", properties: { action: { const: actionId } } },
        outputSchema: { type: "object" },
      }),
      callMachineAction: async ({ method, request }) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          describeRequests.push(request as Record<string, unknown>);
          return {
            protocolVersion: 1,
            projection: { v: 2, generation: 1, agentsById: {}, actionsById: {}, familiesById: {} },
          };
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });
    const materialization = await host({ machineId: "machine-1", directory: "/repo" });
    const contract = await materialization.effects.readActionContract!("session.board.item.upsert");
    expect(contract?.inputSchema).toEqual({
      type: "object",
      properties: { action: { const: "session.board.item.upsert" } },
    });
    expect(describeRequests).toEqual([]);
  });
});
