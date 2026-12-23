import axios from 'axios';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import * as syncTopology from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import * as machineRpcTransport from '@/session/transport/rpc/machineRpc';
import { computeWorkspaceSyncPolicyDigest, type WorkspaceRefV1, type WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';

import { readWorkspaceSyncWorkerTargetSnapshot, createWorkspaceSyncWorkerPreparation, prepareWorkspaceSyncBetween, resolveWorkspaceSyncWorkerTarget, assertWorkspaceSyncWorkerTargetCurrent,
  resolveWorkspaceSyncRelationshipDependencyMachines } from './workspaceSyncPreparation';
import type { WorkspaceSyncStatusV1 } from './workspaceSyncTypes';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

const basePolicy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const contentPolicy = { ...basePolicy, policyDigest: computeWorkspaceSyncPolicyDigest(basePolicy) };
const refs: readonly WorkspaceRefV1[] = [
  { id: 'a', serverId: 's', machineId: 'ma', rootPath: '/a', createdAtMs: 1 },
  { id: 'b', serverId: 's', machineId: 'mb', rootPath: '/b', createdAtMs: 1 },
  { id: 'c', serverId: 's', machineId: 'mc', rootPath: '/c', createdAtMs: 1 },
];
const relationship = (id: string, alpha: string, beta: string, mode: WorkspaceSyncRelationshipV1['mode'] = 'keep_both_in_sync'): WorkspaceSyncRelationshipV1 => ({
  v: 1, relationshipId: id, controllerMachineId: 'ma', alphaWorkspaceRefId: alpha, betaWorkspaceRefId: beta,
  mode, contentPolicy, enabled: true, createdAtMs: 1, updatedAtMs: 1,
});
const workerCopy = (value: WorkspaceSyncRelationshipV1): WorkspaceSyncRelationshipV1 => ({ ...value,
  provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: value.alphaWorkspaceRefId, targetWorkspaceRefId: value.betaWorkspaceRefId },
});
const status = (id: string): WorkspaceSyncStatusV1 => ({
  relationshipId: id, controllerMachineId: 'ma', state: 'watching', alphaPath: '/a', betaPath: '/b', mode: 'keep_both_in_sync',
  endpointStates: {
    alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
    beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
  }, conflictCount: 0, lastCycleObservedAtMs: null,
});

describe('prepareWorkspaceSyncBetween', () => {
  it.each([
    { cause: createRpcCallError({ error: 'Recovery refused', errorCode: 'agent_isolation_unavailable' }), code: 'agent_isolation_unavailable' },
    { cause: Object.assign(new Error('Root changed'), { code: 'root_changed' }), code: 'root_changed' },
    { cause: new Error('Unclassified transport failure'), code: 'workspace_sync_prepare_failed' },
  ])('preserves the flush failure code $code at the route preparation boundary', async ({ cause, code }) => {
    const initial = { workspaceRefs: refs, relationships: [relationship('ab', 'a', 'b')] };
    await expect(prepareWorkspaceSyncBetween({ serverId: 's', sourceWorkspaceRefId: 'a', targetWorkspaceRefId: 'b', initial,
      readCurrent: async () => initial,
      // The flush port can fail on the remote recovery transport before producing a native status.
      flush: async () => { throw cause; },
    })).resolves.toEqual({ ok: false, errorCode: code, completed: [], blockedRelationshipId: 'ab' });
  });

  it('consumes the admitted initial route without another authority read', async () => {
    const initial = { workspaceRefs: refs, relationships: [relationship('ab', 'a', 'b')] };
    let reads = 0;
    const flushed: string[] = [];
    const input = { serverId: 's', sourceWorkspaceRefId: 'a', targetWorkspaceRefId: 'b', initial,
      readCurrent: async () => { reads += 1; return initial; },
      flush: async (id: string) => { flushed.push(id); return status(id); } };
    await expect(prepareWorkspaceSyncBetween(input)).resolves.toMatchObject({ ok: true });
    expect.soft(reads).toBe(0);
    expect(flushed).toEqual(['ab']);
    // Withdrawal belongs to the next admission, not an already admitted effect.
    await expect(prepareWorkspaceSyncBetween({ ...input,
      readCurrent: async () => ({ ...initial, relationships: [] }),
    })).resolves.toMatchObject({ ok: true });
    expect(flushed).toEqual(['ab', 'ab']);
  });

  it('requires an admitted worker copy, ignores ordinary linked roots and retains copy custody at dequeue', () => {
    const ordinary = relationship('ab', 'a', 'b', 'keep_synced');
    const input = { serverId: 's', sourceWorkspaceRefId: 'a', targetMachineId: 'mb', workspaceRefs: refs, relationships: [ordinary],
      relationshipStatuses: [status('ab')] };
    expect(resolveWorkspaceSyncWorkerTarget({ ...input, relationships: [] })).toEqual({ ok: false, errorCode: 'worker_copy_missing' });
    expect(resolveWorkspaceSyncWorkerTarget(input)).toEqual({ ok: false, errorCode: 'worker_copy_missing' });
    const dedicated = workerCopy(ordinary);
    const second = { ...refs[1]!, id: 'ordinary', rootPath: '/ordinary' };
    const basis = resolveWorkspaceSyncWorkerTarget({ ...input, workspaceRefs: [...refs, second],
      relationships: [dedicated, relationship('a-ordinary', 'a', 'ordinary')] });
    expect(basis).toMatchObject({ ok: true, target: { id: 'b' } });
    if (!basis.ok) throw new Error('Dedicated fixture did not resolve');
    expect(() => assertWorkspaceSyncWorkerTargetCurrent(basis, input)).toThrow(expect.objectContaining({ code: 'relationship_changed' }));
  });
  it.each(['paused', 'unavailable', 'watching'] as const)('selects only usable copies for this source workspace when the retained link is %s', retained => {
    const fresh = { ...refs[1]!, id: 'fresh', rootPath: '/fresh' };
    const unrelatedSource = { ...refs[0]!, id: 'other-source', rootPath: '/other-source' };
    const unrelatedTarget = { ...refs[1]!, id: 'other-copy', rootPath: '/other-copy' };
    const input = { serverId: 's', sourceWorkspaceRefId: 'a', targetMachineId: 'mb',
      workspaceRefs: [...refs, fresh, unrelatedSource, unrelatedTarget],
      relationships: [workerCopy(relationship('retained', 'a', 'b')),
        workerCopy(relationship('fresh', 'a', fresh.id)),
        workerCopy(relationship('other', unrelatedSource.id, unrelatedTarget.id))],
      relationshipStatuses: [status('fresh'), status('other'),
        ...(retained === 'unavailable' ? [] : [{ ...status('retained'), state: retained }])],
    };
    expect(resolveWorkspaceSyncWorkerTarget(input)).toMatchObject(retained === 'watching'
      ? { ok: false, errorCode: 'workspace_sync_target_ambiguous' }
      : { ok: true, target: { id: fresh.id }, relationships: [{ relationshipId: 'fresh' }] });
    // Approval carries the selected workspace; a later usable copy cannot
    // replace it or cause the admitted child to select again.
    expect(resolveWorkspaceSyncWorkerTarget({ ...input, relationshipStatuses: [],
      targetWorkspaceRefId: fresh.id })).toMatchObject({ ok: true, target: { id: fresh.id } });
  });
  it('prepares the existing parent relationship from an admitted bind child without changing its execution identity', async () => {
    const child = { id: 'child', serverId: 's', machineId: 'child-machine', rootPath: '/work/custom', createdAtMs: 1 };
    const observation = { nativeResourceId: 'native-child', user: 'coder', workspaceFolder: child.rootPath,
      storage: { kind: 'bind' as const, hostPath: '/a', childPath: child.rootPath } };
    const projection = { relation: { managedMachineId: 'managed-child', managedMachineKind: 'devcontainer' as const, parentMachineId: 'ma' }, observation };
    const managedMachine = { id: 'managed-child', homeId: 's', custodianAccountId: 'owner',
      controller: { machineId: 'ma', installationId: 'controller-installation' },
      launch: { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1, name: 'Child', choices: {} },
      resource: { contributionRef: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1,
        value: {}, devcontainerObservation: observation },
      allocation: 'bound' as const, creationState: 'active' as const, enrolledMachineId: child.machineId,
      desired: 'start' as const, desiredWhen: 'now' as const, intentRevision: 1,
      retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false } satisfies ManagedMachineV1;
    const childMachines = [{ serverId: 's', machineId: child.machineId, installationId: 'child-installation',
      projection, managedMachine, controller: { ...managedMachine.controller, available: true } }];
    const relationships = [workerCopy(relationship('ab', 'a', 'b'))];
    const flushed: string[] = [];
    const input = { serverId: 's', sourceWorkspaceRefId: child.id, targetWorkspaceRefId: 'b',
      readCurrent: async () => ({ workspaceRefs: [...refs, child], relationships, childMachines }),
      flush: async (id: string) => { flushed.push(id); return status(id); } };
    await expect(prepareWorkspaceSyncBetween(input)).resolves.toMatchObject({ ok: true, traversed: [{ relationshipId: 'ab' }] });
    expect(flushed).toEqual(['ab']);
    expect(resolveWorkspaceSyncWorkerTarget({ serverId: 's', sourceWorkspaceRefId: child.id, targetMachineId: 'mb',
      workspaceRefs: [...refs, child], relationships, childMachines, relationshipStatuses: [status('ab')] })).toMatchObject({ ok: true,
      source: { id: 'child', machineId: 'child-machine', rootPath: '/work/custom' }, target: { id: 'b', machineId: 'mb', rootPath: '/b' } });
    expect(resolveWorkspaceSyncWorkerTarget({ serverId: 's', sourceWorkspaceRefId: 'b', targetMachineId: child.machineId,
      workspaceRefs: [...refs, child], relationships, childMachines, relationshipStatuses: [status('ab')] })).toEqual({ ok: false, errorCode: 'worker_copy_missing' });
    const workerBasis = resolveWorkspaceSyncWorkerTarget({ serverId: 's', sourceWorkspaceRefId: child.id, targetMachineId: 'mb',
      workspaceRefs: [...refs, child], relationships, childMachines, relationshipStatuses: [status('ab')] });
    if (!workerBasis.ok) throw new Error('Bind worker fixture did not resolve');
    const replacement = { ...observation, nativeResourceId: 'replacement-native' };
    expect(() => assertWorkspaceSyncWorkerTargetCurrent(workerBasis, { serverId: 's', workspaceRefs: [...refs, child], relationships,
      childMachines: [{ ...childMachines[0]!, projection: { ...projection, observation: replacement },
        managedMachine: { ...managedMachine, resource: { ...managedMachine.resource, devcontainerObservation: replacement } } }] }))
      .toThrow(expect.objectContaining({ code: 'workspace_sync_child_unavailable' }));
    for (const invalid of [
      { ...childMachines[0]!, controller: { ...childMachines[0]!.controller, available: false } },
      { ...childMachines[0]!, managedMachine: { ...managedMachine, enrolledMachineId: 'replacement-child' } },
      { ...childMachines[0]!, projection: { ...projection, observation: { ...observation, nativeResourceId: 'replacement-native' } } },
      { ...childMachines[0]!, projection: { ...projection, observation: { ...observation, workspaceFolder: '/changed-root' } } },
    ]) {
      flushed.length = 0;
      await expect(prepareWorkspaceSyncBetween({ ...input,
        readCurrent: async () => ({ workspaceRefs: [...refs, child], relationships, childMachines: [invalid] }),
      })).resolves.toMatchObject({ ok: false, errorCode: 'workspace_sync_child_unavailable', completed: [] });
      expect(flushed).toEqual([]);
    }
    flushed.length = 0;
    await expect(prepareWorkspaceSyncBetween({ ...input,
      readCurrent: async () => ({ workspaceRefs: [...refs, child], relationships,
        childMachines: [{ ...childMachines[0]!, projection: { ...projection,
          observation: { ...observation, storage: { kind: 'child' as const, childPath: child.rootPath } } },
          managedMachine: { ...managedMachine, resource: { ...managedMachine.resource,
            devcontainerObservation: { ...observation, storage: { kind: 'child' as const, childPath: child.rootPath } } } } }] }),
    })).resolves.toMatchObject({ ok: false, errorCode: 'route_not_found', completed: [] });
    expect(flushed).toEqual([]);
    let reads = 0;
    const changedBind = { ...input,
      readCurrent: async () => ({ workspaceRefs: [...refs, child], relationships,
        childMachines: ++reads === 1 ? childMachines : [{ ...childMachines[0]!, managedMachine: {
          ...managedMachine, resource: { ...managedMachine.resource, devcontainerObservation: {
            ...observation, storage: { ...observation.storage, hostPath: '/replacement-bind' } } } } }] }),
    };
    await expect(prepareWorkspaceSyncBetween(changedBind)).resolves.toMatchObject({ ok: true });
    await expect(prepareWorkspaceSyncBetween(changedBind)).resolves.toMatchObject({ ok: false,
      errorCode: 'workspace_sync_child_unavailable', completed: [] });
    expect(flushed).toEqual(['ab']);
    flushed.length = 0;
    await expect(prepareWorkspaceSyncBetween({ ...input,
      readCurrent: async () => ({ workspaceRefs: [...refs, { ...refs[0]!, id: 'duplicate-parent' }, child], relationships, childMachines }),
    })).resolves.toMatchObject({ ok: false, errorCode: 'workspace_sync_child_unavailable', completed: [] });
    expect(flushed).toEqual([]);
    reads = 0;
    const replacedChild = { ...input,
      readCurrent: async () => ({ workspaceRefs: [...refs, child], relationships,
        childMachines: ++reads === 1 ? childMachines : [{ ...childMachines[0]!, projection: { ...projection, observation: replacement },
          managedMachine: { ...managedMachine, resource: { ...managedMachine.resource, devcontainerObservation: replacement } } }] }),
    };
    await expect(prepareWorkspaceSyncBetween(replacedChild)).resolves.toMatchObject({ ok: true });
    // The next admission can accept the replacement's consistent current facts.
    await expect(prepareWorkspaceSyncBetween(replacedChild)).resolves.toMatchObject({ ok: true });
    expect(flushed).toEqual(['ab', 'ab']);
  });

  it('observes a managed endpoint through its exact controller Machine during relationship retirement', () => {
    const managed: WorkspaceRefV1 = {
      v: 2, kind: 'managed', id: 'guest', serverId: 's', rootPath: '/guest', createdAtMs: 1,
      managedId: 'native-guest', controller: { machineId: 'guest-controller', installationId: 'guest-installation' },
    };
    expect(resolveWorkspaceSyncRelationshipDependencyMachines({
      serverId: 's', relationshipId: 'guest-link', workspaceRefs: [...refs, managed],
      relationships: [relationship('guest-link', 'a', 'guest'), relationship('ab', 'a', 'b')],
      scope: 'relationship',
    }).sort()).toEqual(['guest-controller', 'ma']);
  });

  it('resolves the selected worker from the reviewed source through the canonical star, never another component or first match', () => {
    const relationships = [relationship('ca', 'a', 'c'), workerCopy(relationship('ab', 'a', 'b', 'keep_synced'))];
    const input = { serverId: 's', sourceWorkspaceRefId: 'c', targetMachineId: 'mb', workspaceRefs: refs, relationships,
      relationshipStatuses: [status('ca'), status('ab'), status('a-second')] };
    expect(resolveWorkspaceSyncRelationshipDependencyMachines({ ...input, relationshipId: 'ca' }).sort())
      .toEqual(['ma', 'mb', 'mc']);
    expect(resolveWorkspaceSyncRelationshipDependencyMachines({ ...input, relationshipId: 'ab' }).sort())
      .toEqual(['ma', 'mb', 'mc']);
    expect(resolveWorkspaceSyncWorkerTarget(input)).toMatchObject({ ok: true,
      source: { id: 'c' }, target: { id: 'b' }, relationships: [{ relationshipId: 'ca' }, { relationshipId: 'ab' }] });
    const unrelated = { ...refs[1]!, id: 'unrelated' };
    expect(resolveWorkspaceSyncWorkerTarget({ ...input, workspaceRefs: [...refs, unrelated] })).toMatchObject({ ok: true, target: { id: 'b' } });
    const second = { ...refs[1]!, id: 'second', rootPath: '/second' };
    expect(resolveWorkspaceSyncWorkerTarget({ ...input, workspaceRefs: [...refs, second],
      relationships: [...relationships, workerCopy(relationship('a-second', 'a', 'second'))] }))
      .toEqual({ ok: false, errorCode: 'workspace_sync_target_ambiguous', targetCount: 2 });
    expect(resolveWorkspaceSyncWorkerTarget({ ...input, relationships: [relationships[1]!] }))
      .toMatchObject({ ok: false, errorCode: 'worker_copy_missing' });
    expect(resolveWorkspaceSyncWorkerTarget({ ...input, relationships: [relationship('ca', 'a', 'c', 'keep_synced'), relationships[1]!] }))
      .toMatchObject({ ok: false, errorCode: 'direction_mismatch' });
    const basis = resolveWorkspaceSyncWorkerTarget(input);
    if (!basis.ok) throw new Error('Fixture route unavailable');
    expect(() => assertWorkspaceSyncWorkerTargetCurrent(basis, input)).not.toThrow();
    const changedPolicy = { ...basePolicy, extraIgnorePatterns: ['current-approved-ignore'] };
    expect(() => assertWorkspaceSyncWorkerTargetCurrent(basis, { ...input,
      relationships: [{ ...relationships[0]!, updatedAtMs: 2,
        contentPolicy: { ...changedPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(changedPolicy) } }, relationships[1]!] }))
      .not.toThrow();
    for (const changed of [
      { ...relationships[0]!, relationshipId: 'replacement-source-edge' },
      { ...relationships[0]!, controllerMachineId: 'mc' },
      { ...relationships[0]!, alphaWorkspaceRefId: 'c', betaWorkspaceRefId: 'a' },
    ]) {
      expect(() => assertWorkspaceSyncWorkerTargetCurrent(basis, { ...input,
        relationships: [changed, relationships[1]!] }))
        .toThrow(expect.objectContaining({ code: 'relationship_changed' }));
    }
    expect(() => assertWorkspaceSyncWorkerTargetCurrent(basis, { ...input,
      workspaceRefs: refs.map(ref => ref.id === 'a' ? { ...ref, rootPath: '/replacement-hub' } : ref) }))
      .toThrow(expect.objectContaining({ code: 'workspace_ref_changed' }));
  });

  it('flushes a two-link route in source-to-target order and returns actual facts', async () => {
    const relationships = [relationship('ca', 'a', 'c'), relationship('ab', 'a', 'b', 'keep_synced')];
    const flush = vi.fn(async (id: string) => status(id));
    await expect(prepareWorkspaceSyncBetween({
      sourceWorkspaceRefId: 'c', targetWorkspaceRefId: 'b', readCurrent: async () => ({ workspaceRefs: refs, relationships }), flush,
    })).resolves.toEqual({ ok: true, traversed: [
      { relationshipId: 'ca', policyDigest: contentPolicy.policyDigest, status: status('ca') },
      { relationshipId: 'ab', policyDigest: contentPolicy.policyDigest, status: status('ab') },
    ] });
    expect(flush.mock.calls.map(([id]) => id)).toEqual(['ca', 'ab']);
  });

  it('reports first-link completion and the blocked second link without rollback', async () => {
    const relationships = [relationship('ca', 'a', 'c'), relationship('ab', 'a', 'b', 'keep_synced')];
    const blocked = { ...status('ab'), state: 'conflicted' as const, conflictCount: 1 };
    const flush = vi.fn(async (id: string) => id === 'ca' ? status(id) : blocked);
    await expect(prepareWorkspaceSyncBetween({
      sourceWorkspaceRefId: 'c', targetWorkspaceRefId: 'b', readCurrent: async () => ({ workspaceRefs: refs, relationships }), flush,
    })).resolves.toMatchObject({
      ok: false, errorCode: 'workspace_sync_not_clean',
      completed: [{ relationshipId: 'ca' }], blockedRelationshipId: 'ab', blockedStatus: blocked,
    });
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it('finishes the admitted two-link route after withdrawal and refuses the next admission', async () => {
    const relationships = [relationship('ca', 'a', 'c'), relationship('ab', 'a', 'b', 'keep_synced')];
    let current = relationships;
    const flushed: string[] = [];
    const input = {
      sourceWorkspaceRefId: 'c', targetWorkspaceRefId: 'b',
      readCurrent: async () => ({ workspaceRefs: refs, relationships: current }),
      flush: async (id: string) => {
        flushed.push(id);
        current = [{ ...relationships[0]!, enabled: false }, relationships[1]!];
        return status(id);
      },
    };
    await expect(prepareWorkspaceSyncBetween(input)).resolves.toMatchObject({ ok: true,
      traversed: [{ relationshipId: 'ca' }, { relationshipId: 'ab' }] });
    expect(flushed).toEqual(['ca', 'ab']);
    await expect(prepareWorkspaceSyncBetween(input)).resolves.toMatchObject({ ok: false });
    expect(flushed).toEqual(['ca', 'ab']);
  });
});

describe('createWorkspaceSyncWorkerPreparation', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('reuses the fresh unqueued snapshot once and never calls DAEMON_WORKSPACE_SYNC_LIST on prepareDequeue', async () => {
    // Call-through spies measure derivations without replacing internal domain logic.
    const topology = vi.spyOn(syncTopology, 'deriveWorkspaceSyncTopology');
    const route = vi.spyOn(syncTopology, 'resolveWorkspaceSyncTransferRoute');
    const dir = await mkdtemp(join(tmpdir(), 'ws-prep-rank6-'));
    const targetDir = join(dir, 'target');
    await mkdir(targetDir, { recursive: true });
    try {
      const serverId = 'srv_prep_rank6';
      await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: 'https://prep.invalid' });
      const credentials = { token: `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`, encryption: null };
      const sourceRef: WorkspaceRefV1 = { id: 'src', serverId, machineId: 'ma', rootPath: '/src', projectKey: 'proj-1', createdAtMs: 1 };
      const targetRef: WorkspaceRefV1 = { id: 'tgt', serverId, machineId: 'mb', rootPath: targetDir, projectKey: 'proj-1', createdAtMs: 1 };
      const rel = workerCopy(relationship('rel-1', 'src', 'tgt', 'keep_synced'));
      const rows: import('@happier-dev/protocol/projects/projectAccountRowsV1').ProjectAccountRowV1[] = [
        { key: { kind: 'workspace-ref', serverId, id: 'src' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'src' }, value: sourceRef } } },
        { key: { kind: 'workspace-ref', serverId, id: 'tgt' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'tgt' }, value: targetRef } } },
        { key: { kind: 'relationship-graph' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [rel] } } } },
      ];
      const http = createProjectAccountRowsHttpBoundary(rows);
      let rowListCalls = 0;
      let machineGetCalls = 0;
      vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        if (url.includes('/v1/machines/')) {
          machineGetCalls += 1;
          const id = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
          return { status: 200, data: { machine: { id, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain', managedMachineRef: null } } };
        }
        return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url: string, body?: unknown) => {
        if (url.endsWith('/project-rows/list')) rowListCalls += 1;
        return await http(url, body);
      });
      const rpcSpy = vi.spyOn(machineRpcTransport, 'callMachineRpc').mockResolvedValue({ statuses: [status('rel-1')] });
      const preparation = createWorkspaceSyncWorkerPreparation({
        serverId, serverHttpBaseUrl: 'https://prep.invalid', targetMachineId: 'mb', credentials,
        prepareBetween: async () => ({ ok: true, traversed: [] }),
      });
      const signal = new AbortController().signal;
      const choice = { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: 'mb' } };

      const basis = await preparation.resolveWorkerTarget({ source: sourceRef, signal });
      expect(basis).toMatchObject({ source: sourceRef, target: targetRef, relationships: [rel] });
      expect(topology).toHaveBeenCalledTimes(1);
      expect(route).toHaveBeenCalledTimes(1);
      expect(Array.from(route.mock.calls[0] ?? [])[1]).toBe(topology.mock.results[0]?.value);
      expect(rowListCalls).toBe(1);
      expect(machineGetCalls).toBe(2);
      expect(rpcSpy).toHaveBeenCalledTimes(1);

      // Immediate unqueued prepareDequeue consumes the single-use snapshot: 0 extra Home reads, 0 extra DAEMON_WORKSPACE_SYNC_LIST.
      await preparation.prepareDequeue({ workspace: sourceRef, choice, basis, signal });
      expect(rowListCalls).toBe(1);
      expect(machineGetCalls).toBe(2);
      expect(rpcSpy).toHaveBeenCalledTimes(1);

      // A second prepareDequeue on the same basis MUST re-read Home rows (still without DAEMON_WORKSPACE_SYNC_LIST) and detect relationship changes.
      rows[2] = { key: { kind: 'relationship-graph' }, revision: 2, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [] } } } };
      await expect(preparation.prepareDequeue({ workspace: sourceRef, choice, basis, signal }))
        .rejects.toMatchObject({ code: 'relationship_changed' });
      expect(rowListCalls).toBe(2);
      expect(rpcSpy).toHaveBeenCalledTimes(1);

      // An explicit recheckCurrent: true (e.g. queued operation) MUST re-read Home rows even on first use, still without DAEMON_WORKSPACE_SYNC_LIST.
      rows[2] = { key: { kind: 'relationship-graph' }, revision: 3, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [rel] } } } };
      const freshBasis = await preparation.resolveWorkerTarget({ source: sourceRef, signal });
      expect(rowListCalls).toBe(3);
      expect(rpcSpy).toHaveBeenCalledTimes(2);
      rows[2] = { key: { kind: 'relationship-graph' }, revision: 4, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [] } } } };
      await expect(preparation.prepareDequeue({ workspace: sourceRef, choice, basis: freshBasis, signal, recheckCurrent: true }))
        .rejects.toMatchObject({ code: 'relationship_changed' });
      expect(rowListCalls).toBe(4);
      expect(rpcSpy).toHaveBeenCalledTimes(2);

      for (const scenario of ['same_machine', 'ordinary_link', 'no_links'] as const) {
        topology.mockClear();
        route.mockClear();
        rpcSpy.mockClear();
        rows[2] = { key: { kind: 'relationship-graph' }, revision: 5, content: { t: 'plain', v: {
          key: { kind: 'relationship-graph' }, value: { relationships: scenario === 'no_links' ? []
            : [scenario === 'ordinary_link' ? relationship('ordinary', 'src', 'tgt', 'keep_synced') : rel] },
        } } };
        const targetMachineId = scenario === 'same_machine' ? 'ma' : 'mb';
        const snapshot = await readWorkspaceSyncWorkerTargetSnapshot({ serverId, serverHttpBaseUrl: 'https://prep.invalid',
          sourceWorkspaceRefId: sourceRef.id, targetMachineId, credentials, signal });
        expect(snapshot.relationshipStatuses).toEqual([]);
        expect(topology).toHaveBeenCalledTimes(scenario === 'same_machine' ? 0 : 1);
        expect(route).not.toHaveBeenCalled();
        expect(rpcSpy).not.toHaveBeenCalled();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['clean', 'topology_invalid', 'worker_copy_missing', 'workspace_sync_conflicted',
    'workspace_sync_paused', 'workspace_sync_target_ambiguous'] as const)(
    'derives topology once and each candidate route once while preserving %s', outcome => {
      const topology = vi.spyOn(syncTopology, 'deriveWorkspaceSyncTopology');
      const route = vi.spyOn(syncTopology, 'resolveWorkspaceSyncTransferRoute');
      const dedicated = workerCopy(relationship('ab', 'a', 'b', 'keep_synced'));
      const second = { ...refs[1]!, id: 'second', rootPath: '/second' };
      const relationships = outcome === 'worker_copy_missing' ? []
        : outcome === 'topology_invalid' ? [dedicated, { ...dedicated, relationshipId: 'duplicate' }]
        : outcome === 'workspace_sync_target_ambiguous'
          ? [dedicated, workerCopy(relationship('a-second', 'a', second.id))] : [dedicated];
      const result = resolveWorkspaceSyncWorkerTarget({
        serverId: 's', sourceWorkspaceRefId: 'a', targetMachineId: 'mb',
        workspaceRefs: [...refs, second], relationships,
        relationshipStatuses: [outcome === 'workspace_sync_conflicted'
          ? { ...status('ab'), state: 'conflicted', conflictCount: 1 }
          : outcome === 'workspace_sync_paused' ? { ...status('ab'), state: 'paused' } : status('ab'), status('a-second')],
      });
      expect(result).toMatchObject(outcome === 'clean'
        ? { ok: true, source: refs[0], target: refs[1], relationships: [dedicated] }
        : outcome === 'workspace_sync_target_ambiguous'
          ? { ok: false, errorCode: outcome, targetCount: 2 } : { ok: false, errorCode: outcome });
      expect(topology).toHaveBeenCalledTimes(1);
      expect(route).toHaveBeenCalledTimes(outcome === 'topology_invalid' || outcome === 'worker_copy_missing'
        ? 0 : outcome === 'workspace_sync_target_ambiguous' ? 2 : 1);
      for (const call of route.mock.calls) {
        expect(Array.from(call)[1]).toBe(topology.mock.results[0]?.value);
      }
    });

  it('refuses paused and conflicted worker copies with honest typed codes instead of worker_copy_missing', () => {
    const dedicated = workerCopy(relationship('ab', 'a', 'b', 'keep_synced'));
    const baseInput = {
      serverId: 's', sourceWorkspaceRefId: 'a', targetMachineId: 'mb', workspaceRefs: refs,
    };
    // Paused by relationship.enabled === false
    expect(resolveWorkspaceSyncWorkerTarget({
      ...baseInput,
      relationships: [{ ...dedicated, enabled: false }],
      relationshipStatuses: [{ ...status('ab'), state: 'paused' }],
    })).toEqual({ ok: false, errorCode: 'workspace_sync_paused' });

    // Paused by runtime status.state === 'paused' even when enabled === true
    expect(resolveWorkspaceSyncWorkerTarget({
      ...baseInput,
      relationships: [dedicated],
      relationshipStatuses: [{ ...status('ab'), state: 'paused' }],
    })).toEqual({ ok: false, errorCode: 'workspace_sync_paused' });

    // Conflicted by status.state === 'conflicted'
    expect(resolveWorkspaceSyncWorkerTarget({
      ...baseInput,
      relationships: [dedicated],
      relationshipStatuses: [{ ...status('ab'), state: 'conflicted', conflictCount: 1 }],
    })).toEqual({ ok: false, errorCode: 'workspace_sync_conflicted' });

    // Conflicted by conflictCount > 0 even while state is watching
    expect(resolveWorkspaceSyncWorkerTarget({
      ...baseInput,
      relationships: [dedicated],
      relationshipStatuses: [{ ...status('ab'), state: 'watching', conflictCount: 2 }],
    })).toEqual({ ok: false, errorCode: 'workspace_sync_conflicted' });

    // Truly missing worker copy still returns worker_copy_missing
    expect(resolveWorkspaceSyncWorkerTarget({
      ...baseInput,
      relationships: [],
      relationshipStatuses: [],
    })).toEqual({ ok: false, errorCode: 'worker_copy_missing' });
  });
});
