import { describe, expect, it } from 'vitest';
import { projectProjectListV1, projectScopeKeysV1, resolveProjectContextSourceV1, resolveSessionProjectContextSourceV1 } from './projectListProjectionV1.js';
import { WorkspaceAddressV1Schema, WorkspaceAddressV2Schema } from '../workspaces/workspaceRefV1.js';

describe('qualified Project context Source association', () => {
  it('retains the admitted Session association cause and resolves its Source from the whole Project', () => {
    const workspace = { id: 'checkout', serverId: 'home', projectKey: 'project', machineId: 'machine', rootPath: '/repo', createdAtMs: 1 };
    const resolved = { kind: 'resolved' as const, projectKey: { serverId: 'home', projectKey: 'project' }, ref: workspace };
    expect(resolveSessionProjectContextSourceV1({ resolution: { kind: 'none' }, workspaceRefs: [] })).toEqual({ kind: 'personal' });
    expect(resolveSessionProjectContextSourceV1({ resolution: { kind: 'unavailable' }, workspaceRefs: [] })).toEqual({ kind: 'unavailable' });
    expect(resolveSessionProjectContextSourceV1({ resolution: resolved, workspaceRefs: [workspace] })).toEqual({ kind: 'personal' });
    const sourcedSibling = { ...workspace, id: 'sibling', source: { sourceId: 'source', revision: 1 } };
    expect(resolveSessionProjectContextSourceV1({ resolution: resolved, workspaceRefs: [workspace, sourcedSibling] }))
      .toEqual({ kind: 'source', sourceId: 'source' });
    expect(resolveSessionProjectContextSourceV1({ resolution: resolved, workspaceRefs: [workspace, sourcedSibling,
      { ...sourcedSibling, id: 'competing', source: { sourceId: 'other', revision: 1 } }] })).toEqual({ kind: 'unavailable' });
  });
  it('uses accepted anchors, refuses unknown or competing Sources, and retains personal Projects', () => {
    const projectRef = { serverId: 'home', projectKey: 'project' };
    const workspace = { id: 'checkout', serverId: 'home', projectKey: 'project', machineId: 'machine', rootPath: '/repo', createdAtMs: 1 };
    expect(resolveProjectContextSourceV1({ projectRef, workspaceRefs: [], organizationPresent: false })).toEqual({ kind: 'unavailable' });
    expect(resolveProjectContextSourceV1({ projectRef, workspaceRefs: [workspace], organizationPresent: false })).toEqual({ kind: 'personal' });
    expect(resolveProjectContextSourceV1({ projectRef, workspaceRefs: [], organizationPresent: true })).toEqual({ kind: 'personal' });
    const source = { sourceId: 'source', revision: 1 };
    expect(resolveProjectContextSourceV1({ projectRef, workspaceRefs: [{ ...workspace, source }, { ...workspace, id: 'other', source }], organizationPresent: false }))
      .toEqual({ kind: 'source', sourceId: source.sourceId });
    expect(resolveProjectContextSourceV1({ projectRef, workspaceRefs: [{ ...workspace, source }, { ...workspace, id: 'other', source: { ...source, sourceId: 'competing' } }], organizationPresent: false }))
      .toEqual({ kind: 'unavailable' });
    expect(resolveProjectContextSourceV1({ projectRef, workspaceRefs: [{ ...workspace, serverId: 'foreign', source }], organizationPresent: false }))
      .toEqual({ kind: 'unavailable' });
  });
});

describe('curated Projects list (owner 11-08)', () => {
  const ref = (id: string, extra: Record<string, unknown> = {}) => ({ id, serverId: 'home', machineId: 'm', rootPath: `/${id}`, createdAtMs: 1, ...extra });
  const organization = (projectKey: string, value: Record<string, unknown>) => ({
    key: { kind: 'project-organization' as const, serverId: 'home', projectKey }, value });

  it('keeps native and host checkouts distinct in one Project and retains the native list address', () => {
    const native = { v: 2 as const, kind: 'managed' as const, id: 'native', serverId: 'home', projectKey: 'project',
      managedId: 'guest', controller: { machineId: 'host', installationId: 'current' }, rootPath: '/repo', createdAtMs: 1 };
    const host = { id: 'host', serverId: 'home', projectKey: 'project', machineId: 'host', rootPath: '/repo', createdAtMs: 1 };
    const projection = projectProjectListV1({ serverId: 'home', workspaceRefs: [native, host] });
    expect(projection.projectGroups[0]?.items).toHaveLength(2);
    expect(projection.items.find(item => item.ref.id === native.id)?.workspaceAddress).toEqual({
      v: 2, kind: 'managed', serverId: 'home', workspaceId: 'native', managedId: 'guest',
      controller: native.controller, rootPath: native.rootPath,
    });
    const nativeAddress = projection.items.find(item => item.ref.id === native.id)!.workspaceAddress;
    expect(WorkspaceAddressV2Schema.parse(nativeAddress)).toEqual(nativeAddress);
    expect(WorkspaceAddressV1Schema.safeParse(nativeAddress).success).toBe(false);
    expect(projection.items.find(item => item.ref.id === host.id)?.workspaceAddress).toEqual({
      serverId: 'home', workspaceId: 'host', machineId: 'host', rootPath: '/repo',
    });
    expect(projectProjectListV1({ serverId: 'home', machineId: 'host', workspaceRefs: [native, host] }).items.map(item => item.ref.id))
      .toEqual(['host']);
    expect(resolveProjectContextSourceV1({ projectRef: { serverId: 'home', projectKey: 'project' },
      workspaceRefs: [native, host], organizationPresent: false })).toEqual({ kind: 'personal' });
  });

  it('lists only Projects the person added: an organization row decides, else opened or a Source', () => {
    const projection = projectProjectListV1({ serverId: 'home', listing: 'listed', workspaceRefs: [
      ref('opened', { lastOpenedAtMs: 5 }),
      ref('sourced', { source: { sourceId: 'source', revision: 1 } }),
      ref('shown', {}),
      ref('hidden', { lastOpenedAtMs: 9 }),
      ref('session-old', { createdAtMs: 10 }),
      ref('session-new', { createdAtMs: 20 }),
    ], organizations: [organization('shown', { hidden: false }), organization('hidden', { hidden: true })] });
    expect(projection.listedProjectGroups.map(group => group.projectKey.projectKey).sort()).toEqual(['opened', 'shown', 'sourced']);
    // Session folders wait in "From your sessions", newest first; a hidden Project stays hidden.
    expect(projection.unlistedProjectGroups.map(group => group.projectKey.projectKey)).toEqual(['session-new', 'session-old']);
    expect(projection.hiddenProjectGroups.map(group => group.projectKey.projectKey)).toEqual(['hidden']);
    expect(projection.items.map(item => item.ref.id).sort()).toEqual(['opened', 'shown', 'sourced']);
    // Other consumers keep every visible Project unless they ask for the list.
    const all = projectProjectListV1({ serverId: 'home', workspaceRefs: [ref('opened', { lastOpenedAtMs: 5 }), ref('session-new')] });
    expect(all.items.map(item => [item.ref.id, item.listed])).toEqual([['opened', true], ['session-new', false]]);
    expect(all.projectGroups).toHaveLength(2);
  });

  it("lists a Project's own folder on each computer before the working copies made from it", () => {
    const member = (id: string, machineId: string, createdAtMs: number) =>
      ref(id, { projectKey: 'own', machineId, createdAtMs, lastOpenedAtMs: 50 });
    const refs = [member('workflow-try-2', 'a', 9), member('own', 'a', 1), member('workflow-try-1', 'a', 8),
      member('there-try', 'b', 7), member('there', 'b', 3)];
    const ids = (workspaceRefs: typeof refs) => projectProjectListV1({ serverId: 'home', workspaceRefs }).items.map(item => item.ref.id);
    expect(ids(refs)).toEqual(['own', 'workflow-try-2', 'workflow-try-1', 'there', 'there-try']);
    expect(ids([...refs].reverse())).toEqual(ids(refs));
    // Should one folder ever carry its own opening, that stays the person's choice.
    expect(ids(refs.map(item => item.id === 'workflow-try-1' ? { ...item, lastOpenedAtMs: 60 } : item))[0]).toBe('workflow-try-1');
  });

  it("gives one Project's scope as its anchor plus every member's own id, once each", () => {
    const projection = projectProjectListV1({ serverId: 'home', workspaceRefs: [
      ref('anchor', { projectKey: 'anchor' }), ref('joined', { projectKey: 'anchor' }), ref('worktree', { projectKey: 'anchor' }),
    ] });
    expect([...projectScopeKeysV1(projection.projectGroups[0]!)].sort()).toEqual(['anchor', 'joined', 'worktree']);
  });
});
