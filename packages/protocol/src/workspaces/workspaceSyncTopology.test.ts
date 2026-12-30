import { describe, expect, it } from 'vitest';

import { computeWorkspaceSyncPolicyDigest } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { DevcontainerChildProjectionV1Schema } from '../machines/managed/devcontainerV1.js';
import { ManagedMachineV1Schema } from '../machines/managed/managedMachineV1.js';
import {
  deriveWorkspaceSyncTopology,
  resolveWorkspaceSyncReadControllerV1,
  resolveWorkspaceSyncEndpoint,
  resolveWorkspaceSyncHandoffRoute,
  resolveWorkspaceSyncTransportAddress,
  resolveWorkspaceSyncTransferRoute,
  resolveWorkspaceSyncRelationshipEndpointRoles,
  resolveWorkspaceSyncRelationshipTransferDirection,
} from './workspaceSyncTopology.js';

const policyFields = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const contentPolicy = { ...policyFields, policyDigest: computeWorkspaceSyncPolicyDigest(policyFields) };
const refs = [
  { id: 'a', serverId: 'server', machineId: 'machine-a', rootPath: '/a', createdAtMs: 1 },
  { id: 'b', serverId: 'server', machineId: 'machine-b', rootPath: '/b', createdAtMs: 1 },
  { id: 'c', serverId: 'server', machineId: 'machine-c', rootPath: '/c', createdAtMs: 1 },
];
const relationship = (
  relationshipId: string,
  alphaWorkspaceRefId: string,
  betaWorkspaceRefId: string,
  controllerMachineId: string,
  mode: 'keep_synced' | 'mirror_exactly' | 'keep_both_in_sync' = 'keep_both_in_sync',
  enabled = true,
) => ({
  v: 1 as const,
  relationshipId,
  controllerMachineId,
  alphaWorkspaceRefId,
  betaWorkspaceRefId,
  mode,
  contentPolicy,
  enabled,
  createdAtMs: 1,
  updatedAtMs: 1,
});

describe('workspaceSyncTopology', () => {
  it('routes a daemon-free native endpoint through its controller without aliasing its host root', () => {
    const host = { id: 'host', serverId: 'home', machineId: 'host-machine', rootPath: '/repo', createdAtMs: 1 };
    const native = { v: 2 as const, kind: 'managed' as const, id: 'native', serverId: 'home', managedId: 'guest',
      controller: { machineId: 'host-machine', installationId: 'host-current' }, rootPath: '/repo', createdAtMs: 1 };
    const link = relationship('native-link', host.id, native.id, host.machineId, 'keep_synced');
    const input = { workspaceRefs: [host, native], relationships: [link] };
    expect(deriveWorkspaceSyncTopology(input)).toMatchObject({ issues: [], sets: [{
      hubWorkspaceRefId: host.id, controllerMachineId: host.machineId, relationships: [link],
    }] });
    expect(resolveWorkspaceSyncEndpoint({ ...input, workspace: native })).toEqual({ ok: true, workspace: native, endpoint: native });
    expect(resolveWorkspaceSyncEndpoint({ ...input, namespace: native })).toEqual({ ok: true, endpoint: native });
    for (const namespace of [
      { ...native, managedId: 'other-guest' },
      { ...native, controller: { ...native.controller, installationId: 'replaced' } },
      { ...native, controller: { ...native.controller, machineId: 'other-host' } },
    ]) {
      expect(resolveWorkspaceSyncEndpoint({ ...input, namespace })).toEqual({ ok: false, code: 'workspace_sync_child_unavailable' });
    }
    expect(resolveWorkspaceSyncTransportAddress({ namespace: native })).toEqual({ ok: true,
      address: { machineId: 'host-machine', installationId: 'host-current', managedId: 'guest' } });
    expect(resolveWorkspaceSyncReadControllerV1({ ...input, serverId: 'home', workspaceRefId: native.id,
      relationships: [] })).toBe(host.machineId);
    expect(resolveWorkspaceSyncTransferRoute({ ...input, serverId: 'home', sourceWorkspaceRefId: host.id,
      targetWorkspaceRefId: native.id })).toMatchObject({ ok: true, kind: 'direct', relationships: [link] });
  });

  it('routes reads of an unlinked workspace to its owning Machine without accepting invalid linked topology', () => {
    const input = { serverId: 'server', workspaceRefs: refs, relationships: [] };
    expect(resolveWorkspaceSyncReadControllerV1({ ...input, workspaceRefId: 'a' })).toBe('machine-a');
    expect(() => resolveWorkspaceSyncReadControllerV1({ ...input, workspaceRefId: 'a', controllerMachineId: 'machine-b' }))
      .toThrowError(expect.objectContaining({ code: 'relationship_changed' }));
    expect(() => resolveWorkspaceSyncReadControllerV1({ ...input, workspaceRefId: 'absent' }))
      .toThrowError(expect.objectContaining({ code: 'workspace_ref_not_ready' }));
    expect(() => resolveWorkspaceSyncReadControllerV1({ ...input, workspaceRefId: 'a',
      relationships: [relationship('broken', 'a', 'b', 'machine-c', 'keep_synced')] }))
      .toThrowError(expect.objectContaining({ code: 'workspace_sync_topology_invalid' }));
  });

  it('keeps container workspace execution separate from its former host bind root', () => {
    const physical = { id: 'physical-source', serverId: 'home', machineId: 'parent', rootPath: '/host/source', createdAtMs: 1 };
    const admittedNamespace = { serverId: 'home', machineId: 'child', rootPath: '/workspace/source' };
    const projection = DevcontainerChildProjectionV1Schema.parse({
      relation: { managedMachineId: 'managed-child', managedMachineKind: 'devcontainer', parentMachineId: 'parent' },
      observation: { nativeResourceId: 'container-current', user: 'coder', workspaceFolder: '/workspace/source',
        storage: { kind: 'bind', hostPath: physical.rootPath, childPath: '/workspace/source' } },
    });
    const managedMachine = ManagedMachineV1Schema.parse({
      id: 'managed-child', homeId: 'home', custodianAccountId: 'owner',
      controller: { machineId: 'parent', installationId: 'parent-current' },
      launch: { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1, name: 'Child', choices: {} },
      resource: { contributionRef: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1,
        value: {}, devcontainerObservation: projection.observation },
      enrolledMachineId: 'child', allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now',
      intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    });
    const child = { serverId: 'home', machineId: 'child', installationId: 'child-current', projection, managedMachine,
      controller: { machineId: 'parent', installationId: 'parent-current', available: true } };
    const boundWorkspace = { id: 'child-workspace', ...admittedNamespace, createdAtMs: 1 };
    const input = { workspaceRefs: [physical, boundWorkspace], childMachines: [child] };
    expect(resolveWorkspaceSyncTransportAddress({ namespace: admittedNamespace, childMachines: [child] })).toEqual({ ok: true,
      address: { machineId: 'child', installationId: 'child-current' } });
    expect(resolveWorkspaceSyncEndpoint({ ...input, workspace: boundWorkspace })).toEqual({
      ok: true, workspace: boundWorkspace, endpoint: boundWorkspace,
    });
    expect(resolveWorkspaceSyncEndpoint({ ...input, namespace: admittedNamespace })).toEqual({ ok: true, endpoint: boundWorkspace });
    expect(resolveWorkspaceSyncEndpoint({ ...input, namespace: admittedNamespace, workspaceRefs: [physical] }))
      .toEqual({ ok: false, code: 'workspace_sync_child_unavailable' });
    expect(resolveWorkspaceSyncTransportAddress({ namespace: admittedNamespace, childMachines: [{ ...child,
      projection: { ...projection, observation: { ...projection.observation, nativeResourceId: 'container-replaced' } },
    }] })).toEqual({ ok: false, code: 'workspace_sync_child_unavailable' });
  });

  it('derives mixed-policy saved links around their concrete controller-owned hub', () => {
    const ab = relationship('ab', 'a', 'b', 'machine-a', 'keep_synced');
    const ac = relationship('ac', 'a', 'c', 'machine-a', 'keep_both_in_sync', false);
    const topology = deriveWorkspaceSyncTopology({ workspaceRefs: refs, relationships: [ab, ac] });

    expect(topology.issues).toEqual([]);
    expect(topology.sets).toEqual([{
      hubWorkspaceRefId: 'a',
      controllerMachineId: 'machine-a',
      relationships: [ab, ac],
    }]);
  });

  it('resolves duplicate ref ids only within the explicitly selected Home', () => {
    const ab = relationship('ab', 'a', 'b', 'machine-a');
    const workspaceRefs = [
      ...refs,
      { ...refs[0]!, serverId: 'other-home', machineId: 'other-machine-a' },
      { ...refs[1]!, serverId: 'other-home', machineId: 'other-machine-b' },
    ];

    expect(deriveWorkspaceSyncTopology({
      serverId: 'server', workspaceRefs, relationships: [ab],
    })).toMatchObject({
      issues: [],
      sets: [{ hubWorkspaceRefId: 'a', controllerMachineId: 'machine-a', relationships: [ab] }],
    });
    expect(resolveWorkspaceSyncTransferRoute({
      serverId: 'server', workspaceRefs, relationships: [ab],
      sourceWorkspaceRefId: 'a', targetWorkspaceRefId: 'b',
    })).toMatchObject({ ok: true, kind: 'direct', relationships: [ab] });
    expect(deriveWorkspaceSyncTopology({ workspaceRefs, relationships: [ab] })).toMatchObject({
      sets: [],
      issues: [{ code: 'ambiguous_workspace_ref', relationshipIds: ['ab'], workspaceRefIds: ['a', 'b'] }],
    });
    expect(resolveWorkspaceSyncTransferRoute({
      workspaceRefs, relationships: [ab], sourceWorkspaceRefId: 'a', targetWorkspaceRefId: 'b',
    })).toEqual({ ok: false, code: 'workspace_ref_not_ready', workspaceRefId: 'a' });
  });

  it('refuses same-Home duplicate ids even when the last ref would make topology valid', () => {
    const ab = relationship('ab', 'a', 'b', 'machine-a');
    const workspaceRefs = [{ ...refs[0]!, machineId: 'another-machine' }, ...refs];

    expect(deriveWorkspaceSyncTopology({
      serverId: 'server', workspaceRefs, relationships: [ab],
    })).toMatchObject({
      sets: [],
      issues: [{ code: 'ambiguous_workspace_ref', relationshipIds: ['ab'], workspaceRefIds: ['a'] }],
    });
    expect(resolveWorkspaceSyncTransferRoute({
      serverId: 'server', workspaceRefs, relationships: [],
      sourceWorkspaceRefId: 'a', targetWorkspaceRefId: 'a',
    })).toEqual({ ok: false, code: 'workspace_ref_not_ready', workspaceRefId: 'a' });
  });

  it('does not recover missing or incomplete Home targets from another Home', () => {
    const ab = relationship('ab', 'a', 'b', 'machine-a');
    expect(deriveWorkspaceSyncTopology({
      serverId: 'missing-home', workspaceRefs: refs, relationships: [ab],
    })).toMatchObject({
      sets: [],
      issues: [{ code: 'missing_workspace_ref', relationshipIds: ['ab'], workspaceRefIds: ['a', 'b'] }],
    });
    expect(deriveWorkspaceSyncTopology({
      serverId: ' ', workspaceRefs: refs, relationships: [ab],
    })).toMatchObject({
      sets: [],
      issues: [{ code: 'invalid_workspace_ref', relationshipIds: ['ab'], workspaceRefIds: ['a', 'b'] }],
    });
    expect(resolveWorkspaceSyncTransferRoute({
      serverId: 'missing-home', workspaceRefs: refs, relationships: [ab],
      sourceWorkspaceRefId: 'a', targetWorkspaceRefId: 'b',
    })).toEqual({ ok: false, code: 'workspace_ref_not_ready', workspaceRefId: 'a' });
  });

  it('uses the caller Home alias context for endpoint admission and route topology', () => {
    const ab = relationship('ab', 'a', 'b', 'machine-a');
    const workspaceRefs = refs.map((ref) => ({ ...ref, serverId: 'legacy-profile' }));
    const context = { normalizeServerId: (value: string) => value === 'legacy-profile' ? 'server' : value };

    expect(deriveWorkspaceSyncTopology({
      serverId: 'server', context, workspaceRefs, relationships: [ab],
    })).toMatchObject({
      issues: [],
      sets: [{ hubWorkspaceRefId: 'a', controllerMachineId: 'machine-a', relationships: [ab] }],
    });
    expect(resolveWorkspaceSyncTransferRoute({
      serverId: 'server', context, workspaceRefs, relationships: [ab],
      sourceWorkspaceRefId: 'a', targetWorkspaceRefId: 'b',
    })).toMatchObject({ ok: true, kind: 'direct', relationships: [ab] });
  });

  it('preserves beta-controlled and same-machine bootstrap conventions', () => {
    expect(resolveWorkspaceSyncRelationshipEndpointRoles({
      mode: 'keep_both_in_sync',
      controllerMachineId: 'machine-b',
      alphaMachineId: 'machine-a',
      betaMachineId: 'machine-b',
    })).toEqual({ sourceEndpointRole: 'beta', targetEndpointRole: 'alpha' });
    expect(resolveWorkspaceSyncRelationshipEndpointRoles({
      mode: 'keep_both_in_sync',
      controllerMachineId: 'machine-a',
      alphaMachineId: 'machine-a',
      betaMachineId: 'machine-a',
    })).toEqual({ sourceEndpointRole: 'alpha', targetEndpointRole: 'beta' });
  });

  it('separates initial roles from allowed transfer direction', () => {
    const twoWay = relationship('ab', 'a', 'b', 'machine-b');
    expect(resolveWorkspaceSyncRelationshipTransferDirection({
      relationship: twoWay,
      sourceWorkspaceRefId: 'b',
      targetWorkspaceRefId: 'a',
    })).toEqual({ sourceEndpointRole: 'beta', targetEndpointRole: 'alpha' });
    expect(resolveWorkspaceSyncRelationshipTransferDirection({
      relationship: { ...twoWay, mode: 'keep_synced' },
      sourceWorkspaceRefId: 'b',
      targetWorkspaceRefId: 'a',
    })).toBeNull();
  });

  it('reports cycles and spoke reuse as typed component issues', () => {
    const topology = deriveWorkspaceSyncTopology({
      workspaceRefs: refs,
      relationships: [
        relationship('ab', 'a', 'b', 'machine-a'),
        relationship('ac', 'a', 'c', 'machine-a'),
        relationship('bc', 'b', 'c', 'machine-b'),
      ],
    });
    expect(topology.sets).toEqual([]);
    expect(topology.issues).toContainEqual(expect.objectContaining({
      code: 'unsupported_component',
      relationshipIds: ['ab', 'ac', 'bc'],
    }));
  });

  it('resolves a direct route once and a spoke route in source-to-target order', () => {
    const ac = relationship('ac', 'a', 'c', 'machine-a', 'keep_both_in_sync');
    const ab = relationship('ab', 'a', 'b', 'machine-a', 'keep_synced');

    expect(resolveWorkspaceSyncTransferRoute({
      workspaceRefs: refs,
      relationships: [ac, ab],
      sourceWorkspaceRefId: 'a',
      targetWorkspaceRefId: 'b',
    })).toMatchObject({ ok: true, kind: 'direct', relationships: [ab] });
    expect(resolveWorkspaceSyncTransferRoute({
      workspaceRefs: refs,
      relationships: [ac, ab],
      sourceWorkspaceRefId: 'c',
      targetWorkspaceRefId: 'b',
    })).toMatchObject({ ok: true, kind: 'via_hub', hubWorkspaceRefId: 'a', relationships: [ac, ab] });
  });

  it('rejects reverse one-way transfer but permits a beta-controller two-way source', () => {
    const ac = relationship('ac', 'a', 'c', 'machine-a', 'keep_both_in_sync');
    const ab = relationship('ab', 'a', 'b', 'machine-a', 'keep_synced');
    expect(resolveWorkspaceSyncTransferRoute({
      workspaceRefs: refs,
      relationships: [ac, ab],
      sourceWorkspaceRefId: 'b',
      targetWorkspaceRefId: 'c',
    })).toMatchObject({ ok: false, code: 'direction_mismatch', relationshipId: 'ab' });

    const betaControlled = relationship('ba', 'b', 'a', 'machine-a', 'keep_both_in_sync');
    expect(resolveWorkspaceSyncTransferRoute({
      workspaceRefs: refs,
      relationships: [betaControlled, ac],
      sourceWorkspaceRefId: 'b',
      targetWorkspaceRefId: 'c',
    })).toMatchObject({ ok: true, kind: 'via_hub', relationships: [betaControlled, ac] });
  });

  it('fails closed for a paused or changed selected route without considering another component', () => {
    const ac = relationship('ac', 'a', 'c', 'machine-a', 'keep_both_in_sync');
    const ab = relationship('ab', 'a', 'b', 'machine-a', 'keep_synced', false);
    expect(resolveWorkspaceSyncTransferRoute({
      workspaceRefs: refs,
      relationships: [ac, ab],
      sourceWorkspaceRefId: 'c',
      targetWorkspaceRefId: 'b',
    })).toMatchObject({ ok: false, code: 'relationship_paused', relationshipId: 'ab' });
  });

  it('reads each workspace a fixed number of times while it looks for the one linked folder on a computer', () => {
    const ref = (id: string, machineId: string, rootPath: string) => ({ id, serverId: 'server', machineId, rootPath, createdAtMs: 1 });
    const outer = ref('outer', 'machine-a', '/source');
    const link = relationship('link', outer.id, 'target-0', 'machine-a');
    const readsPerWorkspace = [20, 200].map(count => {
      const workspaceRefs = [outer, ref('inner', 'machine-a', '/source/inner'),
        ...Array.from({ length: count }, (_, index) => ref(`target-${index}`, 'machine-b', `/target-${index}`))];
      let reads = 0;
      expect(resolveWorkspaceSyncHandoffRoute({ serverId: 'server', sourceMachineId: 'machine-a', sourceSessionPath: '/source/inner/task',
        targetMachineId: 'machine-b', workspaceRefs, relationships: [link],
        context: { normalizeServerId: id => { reads += 1; return id; } },
      })).toMatchObject({ ok: true, source: outer, targetRootPath: '/target-0', sessionRelativeCwd: 'inner/task',
        route: { kind: 'direct', relationships: [link] } });
      return reads / workspaceRefs.length;
    });
    // Ten times the workspaces must not mean ten times the reads for each of them.
    expect(readsPerWorkspace[1]).toBeLessThan(2 * readsPerWorkspace[0]!);
  });

  it('reads link endpoints proportionally to the number of links when finding a handoff folder', () => {
    function resolveAndCount(count: number) {
      let reads = 0;
      const links = Array.from({ length: count }, (_, index) => relationship(
        `link-${index}`, `source-${index}`, `target-${index}`, 'machine-a',
      ));
      const relationships = links.map(link => ({
        ...link,
        get alphaWorkspaceRefId() { reads += 1; return link.alphaWorkspaceRefId; },
        get betaWorkspaceRefId() { reads += 1; return link.betaWorkspaceRefId; },
      }));
      const workspaceRefs = links.flatMap((_, index) => [
        { ...refs[0]!, id: `source-${index}`, rootPath: `/source-${index}` },
        { ...refs[1]!, id: `target-${index}`, rootPath: `/target-${index}` },
      ]);

      const route = resolveWorkspaceSyncHandoffRoute({
        serverId: 'server', sourceMachineId: 'machine-a', sourceSessionPath: '/source-0/inner/task',
        targetMachineId: 'machine-b', workspaceRefs, relationships,
      });
      const endpointReads = reads;
      expect(route).toMatchObject({
        ok: true, targetRootPath: '/target-0', sessionRelativeCwd: 'inner/task',
        controllerMachineId: 'machine-a', route: { kind: 'direct', relationships: [links[0]] },
      });
      return endpointReads;
    }

    const readsAt20 = resolveAndCount(20);
    const readsAt200 = resolveAndCount(200);
    expect(readsAt200, `Endpoint reads at 20 and 200 links: ${readsAt20}, ${readsAt200}`).toBeLessThan(20 * readsAt20);
  });
});
