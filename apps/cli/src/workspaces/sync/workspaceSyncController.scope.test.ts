import { expect, it, vi } from 'vitest';
import { WorkspaceSyncController } from './workspaceSyncController';
import { createWorkspaceSyncMutagenAdapter } from './workspaceSyncMutagenAdapter';
import { computeWorkspaceSyncPolicyDigest, type WorkspaceSyncRelationshipV1 } from './workspaceSyncTypes';
import { deriveWorkspaceSyncEndpointId, type MutagenControlCommandV1, type MutagenSessionSummaryV1 } from './transport/workspaceSyncBrokerProtocol';
import { createMutagenChangeWaitBoundary } from './transport/workspaceSyncBrokerClient.testkit';

async function fixture() {
  const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
  const definitions: WorkspaceSyncRelationshipV1[] = Array.from({ length: 5 }, (_, i) => ({
    v: 1, relationshipId: `r${i}`, controllerMachineId: 'm1',
    alphaWorkspaceRefId: i < 2 ? 'hub' : `a${i}`, betaWorkspaceRefId: `b${i}`,
    mode: 'keep_both_in_sync', enabled: true, createdAtMs: 1, updatedAtMs: 1,
    contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
  }));
  const endpointState = { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 };
  let sessions: MutagenSessionSummaryV1[] = definitions.map(row => ({
    identifier: `native-${row.relationshipId}`, name: row.relationshipId,
    labels: {
      'external.owner': 'happier-workspace-sync', 'external.relationship_id': row.relationshipId,
      'external.endpoint_role': 'alpha|beta', 'external.schema': 'workspace-sync-v1',
      'external.policy_digest': row.contentPolicy.policyDigest,
      'external.alpha_workspace_ref_id': row.alphaWorkspaceRefId, 'external.beta_workspace_ref_id': row.betaWorkspaceRefId,
      'external.controller_machine_id': 'm1', 'external.operation_kind': 'relationship', 'external.policy_selection': 'all_files',
    },
    alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(row.relationshipId, 'alpha'), path: '', state: endpointState },
    beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(row.relationshipId, 'beta'), path: '', state: endpointState },
    mode: 'two-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
  }));
  const changes = createMutagenChangeWaitBoundary();
  let pendingWaits = 0;
  // Native process transport and root-custody handles are the system boundaries.
  const send = vi.fn(async (command: MutagenControlCommandV1, signal?: AbortSignal) => {
    if (command.t === 'list') return { sessions, nextCursor: null };
    if (command.t === 'get') return sessions.find(row => row.identifier === command.sessionIdentifier) ?? null;
    if (command.t === 'wait_for_change') {
      if (!signal) throw new Error('Missing native cancellation');
      pendingWaits++;
      try { return { stateIndex: await changes.waitForChange(command.previousStateIndex, signal) }; }
      finally { pendingWaits--; }
    }
    throw new Error(`Unexpected native command: ${command.t}`);
  });
  const resolveWorkspaceRef = (id: string) => ({ machineId: id.startsWith('b') ? 'm2' : 'm1', rootPath: `/${id}` });
  const controller = new WorkspaceSyncController({
    localMachineId: 'm1', resolveWorkspaceRef,
    adapter: createWorkspaceSyncMutagenAdapter({ send, resolveWorkspaceRef }),
    lifecycle: { start: async () => {}, stop: async () => {} },
    rootOwnershipManager: { tryAcquire: async owner => ({ owner: { ...owner, rootFingerprint: null },
      assertCurrentRootIdentity: async () => {}, bindCurrentRootIdentity: async () => {}, release: async () => {} }) },
  });
  for (const row of definitions) await controller.ensure(row);
  send.mockClear();
  return { controller, definitions, send, pendingWaits: () => pendingWaits,
    remove: (id: string) => { sessions = sessions.filter(row => row.name !== id); changes.change(); },
    change: () => { sessions = sessions.map(row => row.name === 'r0' ? { ...row, conflictCount: 3 } : row); changes.change(); } };
}

it.each(['workspace', 'requester', 'missing', 'session'] as const)('reads only consumed relationship statuses for %s scope', async scope => {
  const f = await fixture();
  try {
    f.change();
    const request = scope === 'session' ? { relationshipIds: ['r0', 'r1'] } : scope === 'requester' ? {} : { workspaceRefId: scope === 'missing' ? 'absent' : 'b0' };
    const listed = await f.controller.listRelationships(request,
      undefined, scope === 'requester' ? new Set(['r0', 'r1']) : undefined);
    const expected = scope === 'missing' ? [] : ['r0', 'r1'];
    expect(listed.relationships.map(row => row.definition.relationshipId).sort()).toEqual(expected);
    if (scope !== 'missing') expect(listed.relationships[0]?.status?.conflictCount).toBe(3);
    expect(f.send.mock.calls.filter(([command]) => command.t === 'list')).toHaveLength(0);
    expect(f.send.mock.calls.map(([command]) => command).filter(command => command.t === 'get')
      .map(command => command.sessionIdentifier).sort()).toEqual(expected.map(id => `native-${id}`));
    // A scoped refresh must not delete unrelated projections.
    const all = await f.controller.watchStatuses({ sinceRevision: 0 });
    expect(all.changed && all.snapshot.statuses.map(row => row.relationshipId).sort()).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
  } finally { await f.controller.shutdown(); }
});

it('shares one native wait and one refresh for K concurrent viewers across R relationships', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const f = await fixture();
  const aborts = Array.from({ length: 3 }, () => new AbortController());
  try {
    const initial = await f.controller.watchStatuses({});
    if (!initial.changed) throw new Error('Missing initial snapshot');
    await vi.advanceTimersByTimeAsync(0);
    f.send.mockClear();
    const waits = aborts.map(abort => f.controller.watchStatuses({ sinceRevision: initial.snapshot.revision }, abort.signal));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.pendingWaits()).toBe(1);
    f.send.mockClear();
    f.change();
    const results = await Promise.all(waits);
    expect(results.every(result => result.changed && result.snapshot.statuses.find(row => row.relationshipId === 'r0')?.conflictCount === 3)).toBe(true);
    expect(f.send.mock.calls.filter(([command]) => command.t === 'list')).toHaveLength(1);
    expect(f.send.mock.calls.filter(([command]) => command.t === 'get')).toHaveLength(0);
  } finally {
    aborts.forEach(abort => abort.abort());
    await f.controller.shutdown();
    vi.useRealTimers();
  }
});

it('delivers only requested Session relationships to mixed watch consumers and reports removed rows', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const f = await fixture();
  const abort = new AbortController();
  try {
    const request = { relationshipIds: ['r0'] };
    const initial = await f.controller.watchStatuses(request);
    expect(initial.changed && initial.snapshot.statuses.map(row => row.relationshipId)).toEqual(['r0']);
    if (!initial.changed) throw new Error('Missing initial snapshot');
    f.send.mockClear();
    const narrow = f.controller.watchStatuses({ ...request, sinceRevision: initial.snapshot.revision }, abort.signal);
    const broad = f.controller.watchStatuses({ sinceRevision: initial.snapshot.revision }, abort.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.pendingWaits()).toBe(1);
    f.send.mockClear();
    f.change();
    const [selected, all] = await Promise.all([narrow, broad]);
    expect(selected.changed && selected.snapshot.statuses.map(row => row.relationshipId)).toEqual(['r0']);
    expect(all.changed && all.snapshot.statuses).toHaveLength(5);
    expect(f.send.mock.calls.filter(([command]) => command.t === 'list')).toHaveLength(1);
    if (!selected.changed) throw new Error('Missing selected snapshot');
    const removed = f.controller.watchStatuses({ ...request, sinceRevision: selected.snapshot.revision }, abort.signal);
    await vi.advanceTimersByTimeAsync(0);
    f.remove('r0');
    const missing = await removed;
    expect(missing.changed && missing.snapshot.statuses).toEqual([]);
    const denied = await f.controller.watchStatuses({ relationshipIds: ['r1', 'r2'] }, undefined, new Set(['r1']));
    expect(denied.changed && denied.snapshot.statuses.map(row => row.relationshipId)).toEqual(['r1']);
  } finally { abort.abort(); await f.controller.shutdown(); vi.useRealTimers(); }
});
