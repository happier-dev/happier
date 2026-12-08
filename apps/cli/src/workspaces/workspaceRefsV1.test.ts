import { describe, expect, it } from 'vitest';

import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { materializeWorkspaceRefForMachineRoot, materializeWorkspaceRefForManagedRoot, resolveWorkspaceRefById, resolveWorkspaceRefForMachineRoot } from './workspaceRefsV1';

describe('workspace ref resolution', () => {
    it('uses the exact managed checkout root across separate worktrees and Same folder Sessions', () => {
        const base = { serverId: 'home', managedId: 'sandbox', controller: { machineId: 'machine', installationId: 'install' },
            nowMs: 1 };
        const first = materializeWorkspaceRefForManagedRoot([], { ...base, rootPath: '/repo/worktrees/one',
            createId: () => 'checkout-one' });
        const second = materializeWorkspaceRefForManagedRoot(first.workspaceRefs, { ...base, rootPath: '/repo/worktrees/two',
            createId: () => 'checkout-two' });
        const sameFolder = materializeWorkspaceRefForManagedRoot(second.workspaceRefs, { ...base,
            rootPath: '/repo/worktrees/one', createId: () => 'must-not-be-used' });
        expect(first.workspaceRef.id).not.toBe(second.workspaceRef.id);
        expect(sameFolder.workspaceRef.id).toBe(first.workspaceRef.id);
        expect(sameFolder.created).toBe(false);
    });
    it('keeps a native guest distinct from its controller at the same root and reuses its accepted identity', () => {
        const host = { id: 'host', serverId: 'home', machineId: 'machine', rootPath: '/repo', createdAtMs: 1 };
        const input = { serverId: 'home', managedId: 'guest', controller: { machineId: 'machine', installationId: 'install' },
            rootPath: '/repo', nowMs: 2, createId: () => 'native' };
        const first = materializeWorkspaceRefForManagedRoot([host], input);
        expect(first.workspaceRefs).toHaveLength(2);
        expect(first.workspaceRef).toMatchObject({ id: 'native', v: 2, kind: 'managed', managedId: 'guest', controller: input.controller });
        expect(first.workspaceRef).not.toHaveProperty('machineId');
        expect(resolveWorkspaceRefForMachineRoot(first.workspaceRefs, { serverId: 'home', machineId: 'machine', rootPath: '/repo' })).toEqual(host);
        const again = materializeWorkspaceRefForManagedRoot(first.workspaceRefs, { ...input, rootPath: '/repo/', createId: () => 'unused' });
        expect(again.created).toBe(false);
        expect(again.workspaceRef.id).toBe('native');
        expect(again.workspaceRefs).toHaveLength(2);
        expect(() => materializeWorkspaceRefForManagedRoot([
            ...first.workspaceRefs, { ...first.workspaceRef, id: 'duplicate-native' },
        ], input)).toThrow(expect.objectContaining({ code: 'workspace_ref_ambiguous' }));
    });
    it('uses the admitted Home mapping for stored and target refs without crossing Homes or ambiguity', () => {
        const ref = { id: 'same', serverId: 'alias', machineId: 'machine', rootPath: '/repo', createdAtMs: 1 };
        const context = { normalizeServerId: (id: string) => id === 'alias' ? 'canonical-home' : id };
        expect(resolveWorkspaceRefById([ref], 'same', 'canonical-home', context)).toEqual(ref);
        expect(resolveWorkspaceRefForMachineRoot([ref], { serverId: 'canonical-home', machineId: 'machine', rootPath: '/repo' }, context)).toEqual(ref);
        expect(resolveWorkspaceRefById([ref], 'same', 'foreign', context)).toBeNull();
        expect(resolveWorkspaceRefById([ref, { ...ref, serverId: 'canonical-home' }], 'same', 'canonical-home', context)).toBeNull();
    });
    it('selects the explicitly qualified Home rather than dropping both same-root candidates', () => {
        const refs = ['one', 'two'].map(serverId => ({ id: 'same-id', serverId, machineId: 'machine', rootPath: '/repo', createdAtMs: 1 }));
        expect(resolveWorkspaceRefById(refs, 'same-id', 'two')).toEqual(refs[1]);
        expect(resolveWorkspaceRefForMachineRoot(refs, { serverId: 'two', machineId: 'machine', rootPath: '/repo' })).toEqual(refs[1]);
    });
    it('resolves one canonical workspace identity from machine and normalized root', () => {
        const refs: WorkspaceRefV1[] = [
            { id: 'workspace_a', serverId: 'server_a', machineId: 'machine_a', rootPath: 'C:\\Repo\\', createdAtMs: 1 },
            { id: 'workspace_b', serverId: 'server_b', machineId: 'machine_b', rootPath: '/repo', createdAtMs: 1 },
        ];
        expect(resolveWorkspaceRefForMachineRoot(refs, { serverId: 'server_a', machineId: 'machine_a', rootPath: 'c:/repo' }))
            .toEqual(refs[0]);
        expect(resolveWorkspaceRefForMachineRoot([
            ...refs,
            { ...refs[0]!, id: 'ambiguous', serverId: 'server_other' },
        ], { machineId: 'machine_a', rootPath: 'c:/repo' })).toBeNull();
    });

    it('resolves an id only when exactly one current workspace ref owns it', () => {
        const refs: WorkspaceRefV1[] = [
            { id: 'workspace_a', serverId: 'server_a', machineId: 'machine_a', rootPath: '/repo-a', createdAtMs: 1 },
            { id: 'workspace_b', serverId: 'server_b', machineId: 'machine_b', rootPath: '/repo-b', createdAtMs: 1 },
        ];

        expect(resolveWorkspaceRefById(refs, ' workspace_a ')).toEqual(refs[0]);
        expect(resolveWorkspaceRefById(refs, 'workspace_missing')).toBeNull();
        expect(resolveWorkspaceRefById([...refs, { ...refs[0]!, serverId: 'server_other' }], 'workspace_a')).toBeNull();
    });

    it('materializes one stable ref for a canonical machine/root scope', () => {
        const existing: WorkspaceRefV1 = {
            id: 'workspace_a', serverId: 'server_a', machineId: 'machine_a', rootPath: '/repo', createdAtMs: 1,
        };
        expect(materializeWorkspaceRefForMachineRoot([existing], {
            serverId: 'server_a', machineId: 'machine_a', rootPath: '/repo/', nowMs: 2, createId: () => 'unused',
        })).toEqual({ workspaceRefs: [{ ...existing, projectKey: existing.id }], workspaceRef: { ...existing, projectKey: existing.id }, created: false });

        expect(materializeWorkspaceRefForMachineRoot([], {
            serverId: 'server_a', machineId: 'machine_a', rootPath: '/repo', nowMs: 2, createId: () => 'workspace_new',
        })).toEqual({
            workspaceRefs: [{ id: 'workspace_new', projectKey: 'workspace_new', serverId: 'server_a', machineId: 'machine_a', rootPath: '/repo', createdAtMs: 2 }],
            workspaceRef: { id: 'workspace_new', projectKey: 'workspace_new', serverId: 'server_a', machineId: 'machine_a', rootPath: '/repo', createdAtMs: 2 },
            created: true,
        });
    });

    it('does not reuse a machine/root identity from another Account Home', () => {
        const existing: WorkspaceRefV1 = {
            id: 'workspace_a', serverId: 'server_a', machineId: 'machine_a', rootPath: '/repo', createdAtMs: 1,
        };

        expect(materializeWorkspaceRefForMachineRoot([existing], {
            serverId: 'server_b', machineId: 'machine_a', rootPath: '/repo', nowMs: 2, createId: () => 'workspace_b',
        })).toEqual({
            workspaceRefs: [
                existing,
                { id: 'workspace_b', projectKey: 'workspace_b', serverId: 'server_b', machineId: 'machine_a', rootPath: '/repo', createdAtMs: 2 },
            ],
            workspaceRef: { id: 'workspace_b', projectKey: 'workspace_b', serverId: 'server_b', machineId: 'machine_a', rootPath: '/repo', createdAtMs: 2 },
            created: true,
        });
    });

    it('groups a checkout into its repository\'s Project when its identity first arrives, and anchors Source saves (owner 11-08)', () => {
        const repositoryIdentity = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/repo' };
        const refs = ['first', 'second'].map(id => ({ id, serverId: 'home', machineId: 'machine', rootPath: `/${id}`, createdAtMs: 1 }));
        const accepted = materializeWorkspaceRefForMachineRoot(refs, {
            serverId: 'home', machineId: 'machine', rootPath: '/first', nowMs: 2, createId: () => 'unused',
            repositoryIdentity, source: { sourceId: 'source', revision: 1 },
        });
        expect(accepted.workspaceRef).toMatchObject({ id: 'first', projectKey: 'first', repositoryIdentity, source: { sourceId: 'source', revision: 1 } });
        const enrichedSecond = materializeWorkspaceRefForMachineRoot(accepted.workspaceRefs, {
            serverId: 'home', machineId: 'machine', rootPath: '/second', nowMs: 3, createId: () => 'unused', repositoryIdentity,
        });
        // "second" first learns its repository: it joins the earliest-added checkout of that repository.
        expect(enrichedSecond.workspaceRef.projectKey).toBe('first');
        const additional = materializeWorkspaceRefForMachineRoot(accepted.workspaceRefs, {
            serverId: 'home', machineId: 'another', rootPath: '/clone', nowMs: 3, createId: () => 'new', source: { sourceId: 'source', revision: 1 },
        });
        expect(additional.workspaceRef.projectKey).toBe('first');
    });

    it('materializes a proven main checkout only for a new linked checkout, preserving accepted anchors and explicit parents', () => {
        let id = 0;
        const input = { serverId: 'home', machineId: 'machine', rootPath: '/linked', parentRootPath: '/main',
            nowMs: 1, createId: () => `accepted-${++id}` };
        const family = materializeWorkspaceRefForMachineRoot([], input);
        const main = family.workspaceRefs.find(ref => ref.rootPath === '/main');
        expect(main).toBeDefined();
        expect(family.workspaceRef.projectKey).toBe(main?.projectKey);
        const existing = { id: 'hidden-checkout', projectKey: 'hidden-project', serverId: 'home', machineId: 'machine',
            rootPath: '/linked', createdAtMs: 1 };
        const retained = materializeWorkspaceRefForMachineRoot([existing], input);
        expect(retained.workspaceRefs).toHaveLength(1);
        expect(retained.workspaceRef.projectKey).toBe('hidden-project');
        const explicit = { id: 'parent', projectKey: 'explicit-project', serverId: 'home', machineId: 'controller',
            rootPath: '/host', createdAtMs: 1 };
        const child = materializeWorkspaceRefForMachineRoot([explicit], { ...input, parentWorkspace: {
            serverId: 'home', workspaceId: explicit.id, machineId: explicit.machineId, rootPath: explicit.rootPath } });
        expect(child.workspaceRef.projectKey).toBe('explicit-project');
        expect(child.workspaceRefs.some(ref => ref.rootPath === '/main')).toBe(false);
    });

    it('accepts an admitted child under the exact current parent anchor without merging an existing Project', () => {
        const parent = { id: 'parent', serverId: 'home', machineId: 'controller', rootPath: '/host', projectKey: 'project', createdAtMs: 1 };
        const input = { serverId: 'home', machineId: 'child', rootPath: '/child', parentWorkspace: {
            serverId: 'home', workspaceId: parent.id, machineId: parent.machineId, rootPath: parent.rootPath },
            nowMs: 2, createId: () => 'child-workspace' };
        expect(materializeWorkspaceRefForMachineRoot([parent], input).workspaceRef).toMatchObject({
            id: 'child-workspace', machineId: 'child', rootPath: '/child', projectKey: 'project' });
        const existing = { id: 'existing', serverId: 'home', machineId: 'child', rootPath: '/child', projectKey: 'other-project', createdAtMs: 1 };
        expect(materializeWorkspaceRefForMachineRoot([parent, existing], input).workspaceRef.projectKey).toBe('other-project');
        for (const current of [[], [{ ...parent, serverId: 'other-home' }], [{ ...parent, rootPath: '/replacement-host' }],
            [parent, { ...parent, machineId: 'another-controller' }]]) {
            expect(() => materializeWorkspaceRefForMachineRoot(current, input))
                .toThrow(expect.objectContaining({ code: 'workspace_ref_not_ready' }));
        }
    });
});
