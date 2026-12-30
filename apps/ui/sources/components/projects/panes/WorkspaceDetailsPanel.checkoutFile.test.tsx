import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, standardCleanup } from '@/dev/testkit';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createPluginFileViewerProjectionFixture } from '@/dev/testkit/fixtures/pluginFileViewerProjectionFixture';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { DetailsTabState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { WorkspaceDetailsPanel } = await import('./WorkspaceDetailsPanel');
const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { FileFindSeedHost } = await import('@/components/appShell/panes/fileFindSeedHost');
const { FilePageHeader, FilePageToolbar } = await import('@/components/workspaces/files/file/FilePageHeader');
const { FileEditorPanel } = await import('@/components/workspaces/files/file/editor/FileEditorPanel');
const { DetailsTabStrip } = await import('@/components/appShell/panes/details/workspace/DetailsTabStrip');
const { buildProjectPaneScopeId } = await import('@/components/projects/detail/projectPaneScope');
const { readProjectFileRouteTarget } = await import('@/components/projects/detail/projectRouteState');
const { createSessionPaneDetailsTab } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
const { buildWorkspaceFileLink } = await import('@/utils/url/sessionFileDeepLink');
const { WorkspaceFileDetailsView } = await import('@/components/workspaces/files/details/WorkspaceFileDetailsView');
const { CodeIntelligencePaneTab } = await import('@/components/workspaces/files/intelligence/CodeIntelligencePaneTab');
const { CodeProblemsList } = await import('@/components/workspaces/files/intelligence/CodeProblemsList');
const { useCodeIntelligencePaneProducer } = await import('@/components/workspaces/files/intelligence/codeIntelligencePaneStore');

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
afterEach(async () => { await standardCleanup(); await fixture?.dispose(); });

describe('a Project file of another checkout', () => {
    it('returns Problems to the selected file while the other pinned file stays mounted', async () => {
        const paths = ['a.ts', 'b.ts'] as const;
        const text = 'export const value = 1;\n';
        fixture = await createSessionFilesViewFixture({
            rootPath: '/repo',
            rpc: ({ method, payload }) => {
                const path = (payload as { path?: string } | null)?.path ?? '';
                if (!paths.some(file => path === '/repo/' + file)) return undefined;
                if (method === 'daemon.filesystem.readFile') {
                    return { success: true, content: Buffer.from(text).toString('base64') };
                }
                return { success: true, exists: true, kind: 'file', sizeBytes: text.length };
            },
        });
        const workspaceRef = { id: 'project-a', serverId: fixture.scope.serverId, machineId: fixture.scope.machineId,
            rootPath: '/repo', createdAtMs: 1 };
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [workspaceRef] });
        const scopeId = buildProjectPaneScopeId(workspaceRef.id, workspaceRef.serverId);
        let pane!: ReturnType<typeof useAppPaneScope>;
        const observed: { producer: ReturnType<typeof useCodeIntelligencePaneProducer> } = { producer: null };
        function ProjectPanes() {
            pane = useAppPaneScope(scopeId);
            observed.producer = useCodeIntelligencePaneProducer(scopeId);
            return <>
                <WorkspaceDetailsPanel workspaceRef={workspaceRef} scopeId={scopeId} />
                {pane.scopeState?.right.activeTabId === 'problems' ? (
                    <CodeIntelligencePaneTab scopeId={scopeId} kind="problems" active />
                ) : null}
            </>;
        }
        const screen = await fixture.render(<ProjectPanes />);
        for (const path of paths) {
            const link = new URL(buildWorkspaceFileLink({
                target: { kind: 'project', workspaceRefId: workspaceRef.id, serverId: workspaceRef.serverId,
                    machineId: workspaceRef.machineId, rootPath: workspaceRef.rootPath },
                path,
            }), 'https://happier.test');
            const resource = readProjectFileRouteTarget(Object.fromEntries(link.searchParams));
            const tab = resource ? createSessionPaneDetailsTab(resource) : null;
            if (!tab) throw new Error('Expected a file tab');
            await act(async () => { pane.openDetailsTab(tab, { intent: 'pinned' }); });
            await vi.waitFor(() => expect(observed.producer?.path).toBe(path));
        }
        const [firstTab] = pane.scopeState?.details.tabs ?? [];
        if (!firstTab) throw new Error('Expected the first pinned file');
        await act(async () => { pane.setActiveDetailsTab(firstTab.key); });
        await act(async () => { pane.openRight({ tabId: 'problems' }); });
        expect(screen.findAllByType(WorkspaceFileDetailsView).map(node => node.props.filePath)).toEqual(paths);
        expect(observed.producer?.path).toBe(paths[0]);
        expect(screen.findByType(CodeProblemsList).props.onCheck).toBe(observed.producer?.checkProblems);
    });

    it('is read, searched and saved in its own checkout after it moved into its own window', async () => {
        const path = 'source.txt';
        const files: Record<string, string> = { '/repo/source.txt': 'main copy\n', '/repo-feature/source.txt': 'feature copy\n' };
        fixture = await createSessionFilesViewFixture({ serverIdentityId: 'srv_checkout_file', rootPath: '/repo',
            request: async url => new URL(String(url)).pathname === '/v1/account/project-rows/list'
                ? Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [ref()] })) : new Response('{}', { status: 404 }),
            rpc: ({ method, payload }) => {
                const file = (payload as { path?: string } | null)?.path ?? '';
                if (method === 'daemon.filesystem.readFile') return file in files
                    ? { success: true, content: Buffer.from(files[file]!).toString('base64') } : { success: false, error: 'ENOENT' };
                if (method === 'daemon.filesystem.writeFile') {
                    files[file] = Buffer.from((payload as { content: string }).content, 'base64').toString();
                    return { success: true, hash: 'c'.repeat(64) };
                }
                return { success: true, exists: file in files, kind: 'file', sizeBytes: files[file]?.length ?? 0 };
            } });
        function ref() {
            return { id: 'project-a', serverId: fixture?.scope.serverId ?? 'srv_checkout_file', machineId: fixture?.scope.machineId ?? 'm1',
                rootPath: '/repo', createdAtMs: 1 };
        }
        const workspaceRef = ref();
        fixture.storage.getState().applySettingsLocal({ featureToggles: { ...fixture.storage.getState().settings.featureToggles, 'files.editor': true } });
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [workspaceRef] });
        const scopeId = buildProjectPaneScopeId(workspaceRef.id, workspaceRef.serverId);
        let pane!: ReturnType<typeof useAppPaneScope>;
        // The window of a moved tab knows the Project and the tab, never the source page's selected checkout.
        function MovedTab(props: Readonly<{ tab?: DetailsTabState }>) {
            pane = useAppPaneScope(scopeId);
            return props.tab ? <WorkspaceDetailsPanel key={props.tab.key} workspaceRef={workspaceRef} scopeId={scopeId} destinationTab={props.tab} /> : null;
        }
        const screen = await fixture.render(<MovedTab />);
        for (const rootPath of ['/repo', '/repo-feature']) {
            const link = new URL(buildWorkspaceFileLink({ target: { kind: 'project', workspaceRefId: workspaceRef.id,
                serverId: workspaceRef.serverId, machineId: workspaceRef.machineId, rootPath }, path }), 'https://happier.test');
            const resource = readProjectFileRouteTarget(Object.fromEntries(link.searchParams));
            const tab = resource ? createSessionPaneDetailsTab(resource) : null;
            if (!tab) throw new Error('Expected a file tab');
            await act(async () => { pane.openDetailsTab(tab, { intent: 'pinned' }); });
        }
        const tabs = pane.scopeState?.details.tabs ?? [];
        expect(tabs).toHaveLength(2);
        const show = async (tab: DetailsTabState) => {
            await act(async () => { screen.tree.update(fixture.wrap(<MovedTab tab={tab} />)); });
            await vi.waitFor(() => expect(screen.findByType(FilePageHeader).props.edit).toBeTruthy());
            await flushHookEffects({ cycles: 5 });
        };
        const [mainTab, featureTab] = tabs as [DetailsTabState, DetailsTabState];
        await act(async () => { screen.tree.update(fixture.wrap(<WorkspaceDetailsPanel workspaceRef={workspaceRef} scopeId={scopeId} />)); });
        await vi.waitFor(() => expect(screen.findByType(DetailsTabStrip).props.presentedTitles)
            .toEqual(new Map([[mainTab.key, 'source.txt'], [featureTab.key, 'source.txt · repo-feature']])));
        await act(async () => { screen.tree.update(fixture.wrap(<MovedTab />)); });
        await show(featureTab);
        expect(screen.findByType(FilePageHeader).props.breadcrumbRoot).toBe('repo-feature');
        expect(screen.findByType(FileFindSeedHost).props.destination.scope.rootPath).toBe('/repo-feature');
        await act(async () => { await screen.findByType(FilePageHeader).props.edit.onPress(); });
        await vi.waitFor(() => expect(screen.findByType(FileEditorPanel).props.value).toBe('feature copy\n'));
        await act(async () => { screen.findByType(FileEditorPanel).props.onChange('feature copy, edited\n'); });
        const save = [...screen.findAllByType(FilePageHeader), ...screen.findAllByType(FilePageToolbar)]
            .map(node => node.props.onSaveEditingFile).find(onSave => typeof onSave === 'function');
        await act(async () => { await save(); });
        await vi.waitFor(() => expect(files).toEqual({ '/repo/source.txt': 'main copy\n', '/repo-feature/source.txt': 'feature copy, edited\n' }));

        await show(mainTab);
        await act(async () => { await screen.findByType(FilePageHeader).props.edit.onPress(); });
        await vi.waitFor(() => expect(screen.findByType(FileEditorPanel).props.value).toBe('main copy\n'));
        await show(featureTab);
        if (screen.findAllByType(FileEditorPanel).length === 0) await act(async () => { await screen.findByType(FilePageHeader).props.edit.onPress(); });
        await vi.waitFor(() => expect(screen.findByType(FileEditorPanel).props.value).toBe('feature copy, edited\n'));
    });

    it('is shown by its plugin viewer when it stands alone in its own window', async () => {
        const path = 'shop/suppliers/prices.xlsx';
        const viewer = createPluginFileViewerProjectionFixture({ target: 'project', serverIdentityId: 'srv_file_viewer',
            machineId: 'm1', relativePathPattern: 'shop/*/prices.xlsx' });
        fixture = await createSessionFilesViewFixture({ serverIdentityId: 'srv_file_viewer', rootPath: '/repo',
            request: async url => new URL(String(url)).pathname === '/v1/account/project-rows/list'
                ? Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [ref()] })) : new Response('{}', { status: 404 }),
            rpc: ({ method }) => {
                if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                    return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: viewer.projection });
                }
                if (method === 'daemon.filesystem.readFile') return { success: true, content: Buffer.from([80, 75, 3, 4, 0]).toString('base64') };
                return { success: true, exists: true, kind: 'file', sizeBytes: 5 };
            } });
        function ref() {
            return { id: 'project-a', serverId: fixture?.scope.serverId ?? 'srv_file_viewer', machineId: fixture?.scope.machineId ?? 'm1',
                rootPath: '/repo', createdAtMs: 1 };
        }
        const workspaceRef = ref();
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [workspaceRef] });
        const page = (file: string) => {
            const link = new URL(buildWorkspaceFileLink({ target: { kind: 'project', workspaceRefId: workspaceRef.id,
                serverId: workspaceRef.serverId, machineId: workspaceRef.machineId, rootPath: '/repo' }, path: file }), 'https://happier.test');
            const resource = readProjectFileRouteTarget(Object.fromEntries(link.searchParams));
            const tab = resource ? createSessionPaneDetailsTab(resource) : null;
            if (!tab) throw new Error('Expected a file tab');
            return <WorkspaceDetailsPanel workspaceRef={workspaceRef} scopeId={buildProjectPaneScopeId(workspaceRef.id, workspaceRef.serverId)}
                destinationTab={{ ...tab, isPinned: true, isPreview: false }} />;
        };
        const screen = await fixture.render(page(path));
        const viewers = () => screen.findAllByType(PluginSurfacePlacementHost).map(host => host.props.placement.id);
        await vi.waitFor(() => expect(viewers()).toEqual([viewer.placementId]), { timeout: 5000 });
        await act(async () => { screen.tree.update(fixture.wrap(page('README.md'))); });
        expect(viewers()).toEqual([]);
    });
});
