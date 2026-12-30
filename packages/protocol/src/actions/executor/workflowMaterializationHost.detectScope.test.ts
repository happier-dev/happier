import { describe, expect, it, vi } from 'vitest';
import {
  DaemonContributionRegistryProjectionDescribeResponseSchema,
  PluginProjectionV2Schema,
} from '../../daemon/contributionRegistryProjection.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { formatQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { AutomationRunCauseSchema } from '../../automations/automationRunCause.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { loadWorkspaceManagedSessionDefaultsContextV1 } from '../../projects/loadManagedSessionDefaultsContextV1.js';
import { materializeWorkflowAcceptedSnapshotV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { materializeWorkflowTriggerActionDefinition } from './workflowTriggerConsent.js';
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
      blockId: 'agent-step',
      kind: 'step' as const,
      executionTarget: { kind: 'detached_run' as const },
      selection: {
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent-2', localId: 'agent' } },
      },
    };
    const first = await materialization.effects.resolveTargetAvailability(leaf, { sessionIds: [] });
    const second = await materialization.effects.resolveTargetAvailability(leaf, { sessionIds: [] });
    expect(first).toBe(true);
    expect(second).toBe(true);

    const confined = { ...leaf, selection: { ...leaf.selection, permissionMode: 'default' as const, workspaceWrites: 'deny' as const } };
    expect(await materialization.effects.resolveTargetAvailability(confined, { sessionIds: [] }))
      .toEqual({ code: 'role_policy_unenforceable' });
    expect(await materialization.effects.resolveTargetAvailability(confined, { sessionIds: [], selectionAlreadyAdmitted: true }))
      .toBe(true);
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

describe('Agent choice for a scheduled Role step', () => {
  const agentIds = ['claude', 'codex', 'opencode'] as const;
  type AgentId = typeof agentIds[number];
  type ManagedAgents = Readonly<{ project?: AgentId; projectModel?: string; team: AgentId; teamApprovalProfileId?: string }>;
  const target = (id: AgentId) => ({ kind: 'agent' as const, identity: { pluginId: `happier.agent.${id}`, localId: id } });
  const project = { machineId: 'machine-1', directory: '/repo' };
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1, defaults: { roleId: 'assistant' },
    blocks: [{ kind: 'step', id: 'digest', document: { text: 'Read recent usage', references: [], attachments: [] } }],
  });

  function createHost(installed: readonly AgentId[], managed?: ManagedAgents, failedProbe?: AgentId,
    readRequesterProjectPermission?: () => 'read-only' | 'safe-yolo') {
    const roster = agentIds.map(id => makeAgentEntry(`happier.agent.${id}`, id));
    return createWorkflowMaterializationHostV1({
      serverId: 'home', isHomeEquivalent: () => true, readAuthorizedSession: async () => null,
      readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
      readDefaultSessionAgentTarget: async () => target('claude'),
      readScheduledRoleManagedDefaults: async checkout => managed ? loadWorkspaceManagedSessionDefaultsContextV1({
        ...checkout, serverId: 'home',
      }, {
        readWorkspaceRefs: async () => [
          { id: 'foreign', serverId: 'home', projectKey: 'foreign', machineId: 'machine-2', rootPath: '/repo', createdAtMs: 1,
            source: { sourceId: 'another-project', revision: 1 } },
          { id: 'checkout', serverId: 'home', projectKey: 'digest', machineId: project.machineId, rootPath: '/repo', createdAtMs: 2,
            source: { sourceId: 'digest-source', revision: 1 } },
        ],
        readPersonalDefaults: async () => readRequesterProjectPermission ? { revision: 1, defaults: {
          permissionModeByAgentTargetKey: { [buildBackendTargetKeyV2(target('codex'))]: readRequesterProjectPermission() },
        } } : null,
        readSource: async ({ sourceId }) => sourceId === 'digest-source' ? {
          ok: true, source: { id: sourceId, name: 'Digest', revision: 1, owner: { kind: 'team', teamId: 'digest-team' } },
          canManage: false, ...(managed.project ? { sessionDefaults: { revision: 1, defaults: { defaultAgentTarget: target(managed.project),
            ...(managed.projectModel ? { modelByAgentTargetKey: { [buildBackendTargetKeyV2(target(managed.project))]: { v: 1, updatedAt: 1,
              ref: { agentTargetKey: buildBackendTargetKeyV2(target(managed.project)), providerConnectionId: 'pc_project', modelId: managed.projectModel } } } } : {}),
          } } } : {}),
        } : { ok: false, error: 'source_access_denied' },
        readTeam: async teamId => teamId === 'digest-team' ? { id: teamId, policy: {
          managedDefaults: { team: { defaultAgentTarget: target(managed.team),
            ...(managed.teamApprovalProfileId ? { approvalProfileId: managed.teamApprovalProfileId } : {}),
          }, groups: {} },
        } } : { ok: false, errorCode: 'team_not_found', error: 'team_not_found', effectAttempted: false },
      }) : {},
      callMachineAction: async ({ method }) => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          return { protocolVersion: 1, projection: { v: 2, generation: 1,
            agentsById: Object.fromEntries(roster.map(entry => [entry.id, entry])), actionsById: {}, familiesById: {} } };
        }
        if (method === RPC_METHODS.CAPABILITIES_DETECT) {
          return { protocolVersion: 1, results: Object.fromEntries(roster.map(entry => [`cli.${entry.id}`, {
            ok: true, data: { installed: installed.some(id => id === entry.identity.localId), version: null,
              latestVersion: null, update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
              platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] },
          }]).filter(([id]) => id !== `cli.happier.agent.${failedProbe}/${failedProbe}`)) };
        }
        throw new Error(`Unexpected Machine call: ${method}`);
      },
    });
  }

  async function materialize(installed: readonly AgentId[], managed?: ManagedAgents, failedProbe?: AgentId) {
    const host = createHost(installed, managed, failedProbe);
    const { materialized } = await materializeWorkflowTriggerActionDefinition({ useScheduledRoleAgentDefaults: true,
      definition, inputs: {}, project, executionTarget: { kind: 'session' },
      materializer: await host(project), resolveWorkflow: async () => { throw new Error('No child workflow'); },
      deferTargetAvailability: true,
    });
    return materialized;
  }

  it.each([
    { installed: ['opencode'], chosen: 'opencode', managed: undefined },
    { installed: ['claude', 'opencode'], chosen: 'claude', managed: undefined },
    { installed: ['claude', 'codex', 'opencode'], chosen: 'codex', managed: { project: 'codex', team: 'opencode' } },
    { installed: ['claude', 'codex', 'opencode'], chosen: 'opencode', managed: { team: 'opencode' } },
  ] as const)('chooses $chosen from $installed with managed choice $managed', async ({ installed, chosen, managed }) => {
    expect(await materialize(installed, managed)).toMatchObject({ ok: true, materializedLeaves: [{
      role: { roleId: 'assistant' }, selection: { agentTarget: target(chosen) },
    }] });
  });

  it('starts the Project default Agent on the model the Project chose for it', async () => {
    expect(await materialize(['claude', 'codex'], { project: 'codex', projectModel: 'project-model', team: 'opencode' }))
      .toMatchObject({ ok: true, materializedLeaves: [{ selection: { agentTarget: target('codex'),
        modelSelection: { ref: { agentTargetKey: buildBackendTargetKeyV2(target('codex')), providerConnectionId: 'pc_project', modelId: 'project-model' } } } }] });
  });

  it('uses the requester’s private Project default once for a fresh Workflow and keeps accepted steps on replay', async () => {
    let savedPermission: 'read-only' | 'safe-yolo' = 'read-only';
    const readRequesterProjectPermission = vi.fn(() => savedPermission);
    const requester = { serverId: 'home', accountId: 'requester' };
    const host = createHost(['claude', 'codex'], { team: 'claude', teamApprovalProfileId: 'builtin:external_restricted' },
      undefined, readRequesterProjectPermission);
    const authored = WorkflowDefinitionV1Schema.parse({
      version: 1,
      defaults: { agentTarget: target('codex') },
      blocks: [
        { kind: 'step', id: 'inherits', document: { text: 'Read usage', references: [], attachments: [] } },
        { kind: 'step', id: 'chooses', execution: { permissionMode: 'read-only' },
          document: { text: 'Read the report', references: [], attachments: [] } },
      ],
    });
    const run = async (replay?: NonNullable<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['replay']>) =>
      materializeWorkflowAcceptedSnapshotV1({ ...await host(project), definition: authored, replay, admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: project.machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
          origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'workflow-start', requester } },
          authorization: { principal: { kind: 'host' } },
        },
      });
    const original = await run();
    expect(original).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
      { blockId: 'inherits', selection: { permissionMode: 'read-only' } },
      { blockId: 'chooses', selection: { permissionMode: 'read-only' } },
    ] } });
    if (!original.ok) throw new Error('Expected an accepted Workflow');
    // Shared approvals keep their native tightening-only scope.
    for (const leaf of original.snapshot.materializedLeaves) {
      expect(leaf.selection).not.toHaveProperty('approvalProfileId');
    }
    expect(readRequesterProjectPermission).toHaveBeenCalledTimes(1);

    savedPermission = 'safe-yolo';
    expect(await run()).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
      { blockId: 'inherits', selection: { permissionMode: 'safe-yolo' } },
      { blockId: 'chooses', selection: { permissionMode: 'read-only' } },
    ] } });
    expect(await run({ snapshot: original.snapshot })).toMatchObject({ ok: true, snapshot: {
      materializedLeaves: original.snapshot.materializedLeaves,
    } });
    expect(readRequesterProjectPermission).toHaveBeenCalledTimes(2);
  });

  it.each([{ installed: ['codex', 'opencode'] }, { installed: [] }] as const)('refuses an engine-less Role and lists $installed', async ({ installed }) => {
    expect(await materialize(installed)).toMatchObject({ ok: false, error: {
      code: 'target_unavailable', reason: 'engine_unavailable', roleId: 'assistant', blockId: 'digest', installedAgents: installed,
    } });
  });

  it('refuses to infer a sole installed Agent when another probe is missing', async () => {
    const result = await materialize(['opencode'], undefined, 'claude');
    expect(result).toMatchObject({ ok: false, error: {
      code: 'target_unavailable', reason: 'engine_unavailable', roleId: 'assistant', blockId: 'digest',
    } });
    expect(result).not.toHaveProperty('error.installedAgents');
  });

  it('settles a fresh Role for the scheduled claim without inheriting the origin Agent', async () => {
    const declaration = createHost(['opencode']);
    const fallback = buildBackendTargetKeyV2(target('claude'));
    const host = await declaration({ ...project, roleSelection: { defaultEngine: { agentTargetKey: fallback } } });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'daily',
      occurredAt: 1, evidence: { scheduledFor: 1 }, triggerRevision: 1, occurrenceKey: 'A'.repeat(43) });
    expect(await materializeWorkflowAcceptedSnapshotV1({ ...host, definition,
      admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => ({ ok: true, stamped: { workDepth: 0 } }) },
      context: { source: { kind: 'automation', automationId: 'daily-digest' }, inputs: {},
        machineId: project.machineId, executionTarget: { kind: 'session' },
        actionCaller: { kind: 'automationRun', runId: 'run', automationId: 'daily-digest', cause },
        workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
        authorization: { principal: { kind: 'host' } },
      },
    })).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{
      role: { roleId: 'assistant' }, selection: { agentTarget: target('opencode') },
    }] } });
  });
});
