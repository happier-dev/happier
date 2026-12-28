import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { DetailsTabState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { WorkspaceDetailsPanel } = await import('./WorkspaceDetailsPanel');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { FileFindSeedHost } = await import('@/components/appShell/panes/fileFindSeedHost');
const { FilePageHeader, FilePageToolbar } = await import('@/components/workspaces/files/file/FilePageHeader');
const { FileEditorPanel } = await import('@/components/workspaces/files/file/editor/FileEditorPanel');
const { DetailsTabStrip } = await import('@/components/appShell/panes/details/workspace/DetailsTabStrip');
const { buildProjectPaneScopeId } = await import('@/components/projects/detail/projectPaneScope');
const { readProjectFileRouteTarget } = await import('@/components/projects/detail/projectRouteState');
const { createSessionPaneDetailsTab } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
const { buildWorkspaceFileLink } = await import('@/utils/url/sessionFileDeepLink');

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
afterEach(async () => { await standardCleanup(); await fixture?.dispose(); });

describe('a Project file of another checkout', () => {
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
});
