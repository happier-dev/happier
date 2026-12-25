import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
const { storage } = await import('@/sync/domains/state/storage');
const { useProjectSources } = await import('./useProjectSources');
const { buildProjectAccountRowPhysicalKeyV1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');

afterEach(standardCleanup);

it('joins last observed private checkout facts once for Sources without per-row inspection, and withdraws another Account', async () => {
    const paths: string[] = [];
    const source = { id: 'source-a', revision: 3, name: 'App', audience: [], owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice' };
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://source-repository-facts.test',
        { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } }, 'updated', {
            handleRequest: async path => {
                paths.push(path);
                return path.startsWith('/v1/projects/sources')
                    ? Response.json({ ok: true, sources: [source], coverage: { complete: true, nextCursor: null } }) : null;
            },
        });
    await setServerProfileIdentityForUrl('https://source-repository-facts.test', 'srv_source_repository_facts');
    const scope = storage.getState().profileScope!;
    const observation = { source: { sourceId: source.id, revision: source.revision }, observedAtMs: 20, coverage: 'complete' as const,
        rootFiles: { dockerfile: 'present' as const, compose: 'absent' as const },
        applications: [{ file: 'package.json', framework: 'next', runtime: { name: 'node', version: '22' } }] };
    const ref = { id: 'workspace-a', serverId: 'srv_source_repository_facts', machineId: 'machine-a', rootPath: '/work/app', createdAtMs: 1,
        source: { sourceId: source.id, revision: source.revision }, repositoryObservation: observation };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [ref, { ...ref, id: 'older', repositoryObservation: { ...observation, observedAtMs: 10 } },
        { ...ref, id: 'wrong-revision', source: { ...ref.source, revision: 2 }, repositoryObservation: { ...observation, observedAtMs: 30 } }] });
    const hook = await renderHook(() => useProjectSources(scope, { repositoryFacts: true }));
    try {
        await vi.waitFor(() => expect(hook.getCurrent().state.rows).toHaveLength(1));
        expect(hook.getCurrent().repositoryFacts?.get(source.id)).toMatchObject({ status: 'observed', observation });
        expect(paths.filter(path => path.startsWith('/v1/projects/sources'))).toHaveLength(1);
        expect(paths.filter(path => path.includes('projects.inspect'))).toEqual([]);
        await act(async () => applyProjectAccountRowsFixture(storage, {
            workspaceRefs: [{ ...ref, source: { ...ref.source, revision: 2 } }],
            // The row owner retains omitted rows without a tombstone; withdraw the other checkout observations explicitly.
            revisionsByPhysicalKey: Object.fromEntries([ref.id, 'older', 'wrong-revision'].map(id => [
                buildProjectAccountRowPhysicalKeyV1({ kind: 'workspace-ref', serverId: ref.serverId, id }), 1,
            ])),
        }));
        expect(hook.getCurrent().repositoryFacts?.get(source.id)).toEqual({ status: 'unknown' });
        await act(async () => storage.setState({ profileScope: { ...scope, accountId: 'another-account' } }));
        expect(hook.getCurrent().repositoryFacts?.get(source.id)).toEqual({ status: 'unknown' });
    } finally {
        await hook.unmount();
        await fixture.dispose();
    }
});

it('reads the branch and base commit of a chosen checkout that is a folder on a server', async () => {
    const source = { id: 'source-a', revision: 3, name: 'App', audience: [], owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice' };
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://source-server-folder.test',
        { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } }, 'updated', {
            handleRequest: async path => path.startsWith('/v1/projects/sources') ? Response.json({ ok: true, source, canManage: true }) : null,
        });
    await setServerProfileIdentityForUrl('https://source-server-folder.test', 'srv_source_server_folder');
    const { useProjectSourceWorkspaceChoice } = await import('./ProjectSourceWorkspaceChoice');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { workspaceScopeFromProject } = await import('@/sync/domains/workspaces/workspaceScope');
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const ref = { v: 2 as const, kind: 'managed' as const, id: 'guest-checkout', serverId: 'srv_source_server_folder', managedId: 'guest',
        controller: { machineId: 'machine-a', installationId: 'installation' }, rootPath: '/guest/app', createdAtMs: 1 };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [ref] });
    storage.getState().updateWorkspaceScmSnapshot(workspaceScopeFromProject(ref, ref.rootPath), { projectKey: 'guest', fetchedAt: 1,
        repo: { isRepo: true, rootPath: ref.rootPath },
        branch: { head: 'main', headOid: 'a'.repeat(40), upstream: null, ahead: 0, behind: 0, detached: false },
        stashCount: 0, hasConflicts: false, entries: [], totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0,
            includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } });
    const hook = await renderHook(() => useProjectSourceWorkspaceChoice({ lifetime, sourceId: source.id, destination: true,
        value: { kind: 'workspace-ref', serverId: ref.serverId, id: ref.id } }));
    try {
        expect(hook.getCurrent().workspace?.id).toBe(ref.id);
        expect(hook.getCurrent()).toMatchObject({ baseCommit: 'a'.repeat(40), baseBranch: 'main' });
    } finally {
        await hook.unmount();
        await fixture.dispose();
    }
});

it('reuses the settled Source list on warm navigation, then fetches a dormant Source change on demand', async () => {
    let reads = 0;
    let rows = [{ id: 'source-a', revision: 1, name: 'Harbor Notes', audience: [], owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice' }];
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://source-warm-navigation.test',
        { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } }, 'updated', {
            async handleRequest(path) {
                if (!path.startsWith('/v1/projects/sources')) return null;
                reads += 1;
                return Response.json({ ok: true, sources: rows, coverage: { complete: true, nextCursor: null } });
            },
        });
    const scope = storage.getState().profileScope!;
    const open = () => renderHook(() => useProjectSources(scope));
    let hook: Awaited<ReturnType<typeof open>> | undefined;
    try {
        hook = await open();
        await vi.waitFor(() => expect(hook?.getCurrent().state.rows).toHaveLength(1));
        expect(reads).toBe(1);
        await hook.unmount();

        hook = await open();
        await vi.waitFor(() => expect(hook?.getCurrent().state.status).toBe('ready'));
        expect(hook.getCurrent().state.rows[0]?.name).toBe('Harbor Notes');
        expect(reads, 'a warm revisit with no Source change adds no GET').toBe(1);
        await hook.unmount();
        hook = undefined;

        rows = [];
        await act(async () => publishHomeAccountChange(scope.serverId, [PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1]));
        expect(reads, 'an unpresented catalog never fetches on a Home wake').toBe(1);

        hook = await open();
        await vi.waitFor(() => expect(hook?.getCurrent().state.rows).toEqual([]));
        expect(reads, 'a new reader sees the withdrawn Source').toBe(2);
    } finally {
        await hook?.unmount();
        await fixture.dispose();
    }
});
