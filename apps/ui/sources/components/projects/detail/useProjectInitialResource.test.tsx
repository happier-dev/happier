import * as React from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { installAppPaneScopeHostCommonModuleMocks } from '@/components/appShell/panes/appPaneScopeHostTestHelpers';
import { DestinationInstanceHost, useDestinationPaneScopeId, useDestinationParams, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { buildProjectPaneScopeId } from './projectPaneScope';
import { useProjectInitialResource } from './useProjectInitialResource';
import { buildProjectRouteHref, readProjectFileRouteTarget } from './projectRouteState';
import { useFullscreenDetailsRouteController } from '@/components/workspaceCockpit/useFullscreenDetailsRouteController';
import { useProjectRouteActions } from './useProjectRouteActions';
import { useProjectRouteHeaderOptions } from './useProjectRouteHeaderOptions';
import { buildWorkspaceFileViewPatch, readWorkspaceFileView } from '@/components/workspaces/files/details/workspaceFileDetails/workspaceFileView';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { registerMountedWorkspaceAction } from '@/components/appShell/workspace/workspaceActionRuntime';
import { createWorkspaceActionAdapter } from '@/components/appShell/workspace/workspaceActions';
import { createWorkspaceNavigationAdapter } from '@/components/appShell/workspace/workspaceNavigationAdapter';
import { createWorkspaceState, reduceWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { resolveWorkspaceEntityDrop } from '@/components/appShell/workspace/workspaceEntityDrop';
import { buildRepositoryFileDragItem, resolveWorkspaceDestinationEntityItem } from '@/components/appShell/workspace/workspaceEntitySource';
import { resolveHref } from 'expo-router/build/link/href';
import { buildWorkspaceFileLink, readFileTargetAnchorResource, type FileTargetAnchor } from '@/utils/url/sessionFileDeepLink';

const nativeRoute = vi.hoisted(() => ({
    routes: [] as { key: string; name: string; params: Record<string, string> }[],
    index: 0,
    setParams: vi.fn(),
    resetParams: () => {},
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const expo = createExpoRouterMock({
        params: () => nativeRoute.routes[nativeRoute.index]?.params ?? {},
        navigation: {
            isFocused: () => true,
            getState: () => nativeRoute,
            goBack: () => { nativeRoute.index -= 1; },
        },
        router: { setParams: nativeRoute.setParams },
    });
    nativeRoute.resetParams = expo.resetParams;
    return expo.module;
});
// The test renderer has no measured viewport. Render the real diff rows with the recycler boundary.
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module;
});
installAppPaneScopeHostCommonModuleMocks();
const { Pressable } = await import('react-native');
const { RetainedPanelSurface } = await import('@/components/ui/panels/RetainedPanelSurface');
const { ScmStashDetailsCore } = await import('@/components/workspaces/scm/stash/ScmStashDetailsCore');
const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');

const acceptedRef: WorkspaceRefV1 = { id: 'project-a', serverId: 'home-a', machineId: 'machine-a',
    rootPath: '/repo', label: 'Project', createdAtMs: 1, lastOpenedAtMs: null };

function ProjectResourceProbe(_props: Readonly<{
    scopeId: string;
    tabs: NonNullable<AppPaneScopeApi['scopeState']>['details']['tabs'];
    detailsIsOpen: boolean;
    activeFile: string | null;
    tabState: NonNullable<AppPaneScopeApi['scopeState']>['details']['tabState'];
    selectDefaultViewer: () => void;
    hide: () => void;
    right: NonNullable<AppPaneScopeApi['scopeState']>['right'] | undefined;
    bottom: NonNullable<AppPaneScopeApi['scopeState']>['bottom'] | undefined;
    initialFile: string | undefined;
    close: (path?: string) => void;
    openStash: () => void;
    selectFile: () => void;
    selectAnchoredFile: () => void;
    pinPdf: () => void;
    selectPreviewFile: () => void;
    closeCurrent: () => void;
    selectPage: () => void;
}>) { return null; }

function Body(props: Readonly<{ onDismiss?: () => void; workspaceRef?: WorkspaceRefV1 | null; nativeBack?: boolean }> = {}) {
    const pane = useAppPaneScope(useDestinationPaneScopeId(buildProjectPaneScopeId('project-a')));
    const actions = useProjectRouteActions({ workspaceRef: { id: 'project-a', serverId: 'home-a', machineId: 'machine-a',
        rootPath: '/repo', label: 'Project', createdAtMs: 1, lastOpenedAtMs: null },
        activeRootPath: '/repo/feature', activeWorktreeId: 'checkout-a', pane });
    const { resourcePending, backToStash } = useProjectInitialResource(pane, props.workspaceRef === undefined ? acceptedRef : props.workspaceRef);
    useFullscreenDetailsRouteController({ resetKey: pane.scopeId, enabled: Boolean(props.onDismiss), isFocused: true,
        hydrated: true, detailsIsOpen: pane.scopeState?.details.isOpen ?? false,
        hasDetails: Boolean(pane.scopeState?.details.tabs.length), keepRouteWhenEmpty: resourcePending,
        onDismissRoute: props.onDismiss ?? (() => {}), onCloseDetails: pane.closeDetails });
    const params = useDestinationParams<{ initialFile?: string }>();
    const probe = React.createElement(ProjectResourceProbe, { scopeId: pane.scopeId, tabs: pane.scopeState?.details.tabs ?? [],
        detailsIsOpen: pane.scopeState?.details.isOpen ?? false, hide: pane.closeDetails,
        activeFile: pane.scopeState?.details.activeTabKey ?? null,
        tabState: pane.scopeState?.details.tabState ?? {},
        selectDefaultViewer: () => {
            const key = pane.scopeState?.details.activeTabKey;
            if (key) pane.patchDetailsTabState(key, buildWorkspaceFileViewPatch(pane.scopeState?.details.tabState[key], { viewer: 'default', mode: 'file' }));
        },
        right: pane.scopeState?.right,
        bottom: pane.scopeState?.bottom,
        initialFile: params.initialFile, close: (path = 'src/index.ts') => pane.closeDetailsTab(`file:${path}`),
        openStash: () => pane.openDetailsTab({ key: 'scmStash', kind: 'scmStash', title: 'Stash', resource: { kind: 'scmStash' } }, { intent: 'pinned' }),
        selectFile: () => pane.openDetailsTab(createWorkspaceFileDetailsTab('src/current.ts'), { intent: 'pinned' }),
        selectAnchoredFile: () => pane.openDetailsTab(createWorkspaceFileDetailsTab('src/current.ts',
            { kind: 'range', filePath: 'src/current.ts', startLine: 3, endLine: 5 }, 'file', { view: 'view', blame: false }), { intent: 'pinned' }),
        pinPdf: () => pane.pinDetailsTab('file:docs/retry-guide.pdf'),
        selectPreviewFile: () => pane.openDetailsTab(createWorkspaceFileDetailsTab('src/current.ts'), { intent: 'preview' }),
        closeCurrent: () => pane.closeDetailsTab('file:src/current.ts'),
        selectPage: () => actions.navigateToSegment({ segment: 'changes' }) });
    return props.nativeBack ? <><ProjectPhoneHeader beforeBack={backToStash} onBack={pane.closeDetails} />{probe}</> : probe;
}

function ReopenHarness(props: Readonly<{ raw?: boolean }> = {}) {
    const [state, setState] = React.useState(() => createWorkspaceState({ id: 'a', pinned: false, preview: false,
        target: { kind: 'project', params: { workspaceRefId: 'project-a', serverId: 'home-a', pageId: 'code',
            initialFile: 'docs/retry-guide.pdf', activeRootPath: '/repo', fileOpenAs: 'preview',
            ...(props.raw ? { fileViewer: 'text', fileView: 'view' } : {}),
            layoutId: 'layout-a', comparisonId: 'comparison-a', right: 'files', codeKind: 'folder', codePath: 'docs' } } }));
    const current = React.useRef(state);
    current.current = state;
    const navigation = React.useMemo(() => createWorkspaceNavigationAdapter({
        getState: () => current.current,
        getCatalog: () => resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: true, workflows: true, friends: false }, pages: [] }),
        dispatch: action => { current.current = reduceWorkspaceState(current.current, action); setState(current.current); },
        // Expo/browser URL projection is a platform boundary; destination admission stays real.
        transport: { commit: () => {} }, createId: () => 'another-tab', onChange: () => {},
    }), []);
    const execute = React.useMemo(() => createWorkspaceActionAdapter({ getState: () => current.current,
        navigation, readCanvas: () => null, createId: () => 'another-tab' }), [navigation]);
    const destinationNavigation = React.useMemo<DestinationNavigation>(() => ({ push: () => {}, back: () => {},
        replace: href => { navigation.openHref(resolveHref(href), { tabId: 'a', replace: true }); },
        setParams: params => { navigation.setParams('a', params); },
    }), [navigation]);
    return <AppPaneProvider><DestinationInstanceHost tabId="a"
        ref={state.tabs.a.target} pathname="/projects/project-a/code" focused visible navigation={destinationNavigation}>
        <Body />
        {React.createElement('ReopenResource', { params: state.tabs.a.target.params,
            open: (anchor?: FileTargetAnchor) => execute('workspace.tabs.open', { file: { target: { kind: 'project', workspaceRefId: 'project-a',
                serverId: 'home-a', machineId: 'machine-a', rootPath: '/repo' }, path: 'docs/retry-guide.pdf', ...(props.raw ? { viewer: 'text', view: 'view' } : {}), ...(anchor ? { anchor } : {}) }, mode: 'preview' }) })}
    </DestinationInstanceHost></AppPaneProvider>;
}

function ProjectPhoneHeader(props: Readonly<{ beforeBack?: () => boolean; onBack?: () => void }> = {}) {
    const { headerLeft } = useProjectRouteHeaderOptions({ workspaceRef: acceptedRef, testIdPrefix: 'project',
        showWorktreesButton: false, onOpenTerminal: () => {}, ...props });
    return typeof headerLeft === 'function' ? headerLeft() : null;
}

const stashAdapter = {
    list: async () => ({ success: true, stashes: [{ stashRef: 'stash@{0}', stashOid: 'a'.repeat(40), kind: 'branch' as const, branch: 'main' }] }),
    show: async () => ({ success: true, diff: [
        'diff --git a/old.txt b/alpha.txt', 'similarity index 100%',
        'rename from old.txt', 'rename to alpha.txt', '',
    ].join('\n') }),
    pop: async () => ({ success: true }),
    drop: async () => ({ success: true }),
    apply: async () => ({ success: true }),
};

function ProjectStashEntry({ openFile }: Readonly<{ openFile: (path: string) => void }>) {
    const pane = useAppPaneScope(useDestinationPaneScopeId(buildProjectPaneScopeId(acceptedRef.id)));
    const details = pane.scopeState?.details;
    return <>
        <Pressable testID="project-open-stash" onPress={() => pane.openDetailsTab({
            key: 'scmStash', kind: 'scmStash', title: 'Stash', resource: { kind: 'scmStash' },
        }, { intent: 'pinned' })} />
        {details?.isOpen && details.tabs.some(tab => tab.kind === 'scmStash') &&
            <RetainedPanelSurface isActive={details.activeTabKey === 'scmStash'} mode="flow">
                <ScmStashDetailsCore adapter={stashAdapter} scopeResetKey="project-a" onOpenFile={openFile} />
            </RetainedPanelSurface>}
    </>;
}

function ProjectFileHistoryHarness({ pageId, pinned, stash }: Readonly<{ stash?: boolean; pageId: 'overview' | 'code' | 'changes'; pinned: boolean }>) {
    const [state, setState] = React.useState(() => createWorkspaceState({ id: 'a', pinned: false, preview: false,
        target: { kind: 'project', params: { workspaceRefId: 'project-a', serverId: 'home-a', pageId } } }));
    const current = React.useRef(state);
    const navigation = React.useMemo(() => createWorkspaceNavigationAdapter({
        getState: () => current.current,
        getCatalog: () => resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: true, workflows: true, friends: false }, pages: [] }),
        dispatch: action => { current.current = reduceWorkspaceState(current.current, action); setState(current.current); },
        transport: { commit: href => window.history.replaceState(null, '', href) }, createId: () => 'another-tab', onChange: () => {},
    }), []);
    React.useLayoutEffect(() => {
        navigation.initialize(window.location.pathname + window.location.search);
    }, [navigation]);
    const destinationNavigation = React.useMemo<DestinationNavigation>(() => ({
        push: href => { navigation.openHref(resolveHref(href), { tabId: 'a' }); },
        replace: href => { navigation.openHref(resolveHref(href), { tabId: 'a', replace: true }); },
        setParams: (params, history) => { navigation.setParams('a', params, history); },
        canGoBack: () => navigation.canGoBack,
        back: () => { navigation.step(-1); },
    }), [navigation]);
    const fileHref = (path: string) => buildProjectRouteHref({ workspaceRefId: acceptedRef.id, serverId: acceptedRef.serverId, segment: 'code',
        activeRootPath: acceptedRef.rootPath, defaultRootPath: acceptedRef.rootPath,
        initialResource: { kind: 'file', path, openAs: pinned ? 'pinned' : 'preview' } });
    return <AppPaneProvider><DestinationInstanceHost tabId="a" phone
        ref={state.tabs.a.target} pathname={window.location.pathname} focused visible navigation={destinationNavigation}>
        <ProjectPhoneHeader />
        <Body />
        {stash && <ProjectStashEntry openFile={path => destinationNavigation.push(fileHref(path))} />}
        {React.createElement('OpenProjectFile', { open: () => destinationNavigation.push(fileHref('alpha.txt')) })}
    </DestinationInstanceHost></AppPaneProvider>;
}

describe('project initial resource admission', () => {
    it('returns from a Project stash file to the stash and then Changes on phone', async () => {
        installAppPaneScopeHostCommonModuleMocks({ getDimensions: () => ({ width: 390, height: 844 }) });
        onTestFinished(() => installAppPaneScopeHostCommonModuleMocks());
        const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
        const browser = await installBrowserRuntimeForTests({ url: 'https://happier.test/projects/project-a/changes?serverId=home-a' });
        onTestFinished(() => browser.restore());
        const screen = await renderScreen(<ProjectFileHistoryHarness pageId="changes" pinned={false} stash />);
        const probe = () => screen.root.findByType(ProjectResourceProbe).props;
        await screen.pressByTestIdAsync('project-open-stash');
        await vi.waitFor(() => expect(probe()).toMatchObject({ activeFile: 'scmStash', detailsIsOpen: true }));
        expect(new URL(window.location.href).searchParams.get('details')).toBe('scmStash');
        await vi.waitFor(() => expect(screen.findHostByTestId('diff-files-open:alpha.txt::0')).not.toBeNull());
        const stashPanel = screen.findHostByTestId('scm-stash-details-header');
        expect(stashPanel).not.toBeNull();
        await screen.pressByTestIdAsync('diff-files-open:alpha.txt::0');
        expect(probe()).toMatchObject({ activeFile: 'file:alpha.txt', detailsIsOpen: true });
        await screen.pressByTestIdAsync('project-back');
        expect(probe()).toMatchObject({ activeFile: 'scmStash', detailsIsOpen: true });
        expect(screen.findHostByTestId('scm-stash-details-header')).toBe(stashPanel);
        expect(screen.findHostByTestId('diff-files-open:alpha.txt::0')).not.toBeNull();
        await screen.pressByTestIdAsync('project-back');
        expect(probe().detailsIsOpen).toBe(false);
        expect(window.location.pathname).toBe('/projects/project-a/changes');
    });

    it.each([
        { pageId: 'overview', pinned: false },
        { pageId: 'code', pinned: false },
        { pageId: 'code', pinned: true },
    ] as const)('dismisses the file when phone Project Back returns to $pageId (pinned: $pinned)', async entry => {
        installAppPaneScopeHostCommonModuleMocks({ getDimensions: () => ({ width: 390, height: 844 }) });
        onTestFinished(() => installAppPaneScopeHostCommonModuleMocks());
        const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
        const origin = `/projects/project-a/${entry.pageId}`;
        const browser = await installBrowserRuntimeForTests({ url: `https://happier.test${origin}?serverId=home-a` });
        onTestFinished(() => browser.restore());
        const screen = await renderScreen(<ProjectFileHistoryHarness {...entry} />);
        const probe = () => screen.root.findByType(ProjectResourceProbe).props;
        const open = screen.root.findByType('OpenProjectFile').props.open;
        expect(probe().detailsIsOpen).toBe(false);
        await act(async () => { open(); });
        expect(new URL(window.location.href).searchParams.get('initialFile')).toBe('alpha.txt');
        expect(probe()).toMatchObject({ activeFile: 'file:alpha.txt', detailsIsOpen: true });

        await screen.pressByTestIdAsync('project-back');
        expect(window.location.pathname).toBe(origin);
        expect(new URL(window.location.href).searchParams.has('initialFile')).toBe(false);
        expect(probe().detailsIsOpen).toBe(false);
        if (entry.pinned) expect(probe().tabs).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'file:alpha.txt' })]));

        await act(async () => { open(); });
        expect(probe()).toMatchObject({ activeFile: 'file:alpha.txt', detailsIsOpen: true });
    });

    it.each(['close Details', 'native stack pop'] as const)('restores file A and then its folder after a %s from file B', async back => {
        installAppPaneScopeHostCommonModuleMocks({ getPlatformOS: () => 'android', getDimensions: () => ({ width: 393, height: 873 }) });
        onTestFinished(() => {
            nativeRoute.routes = [];
            nativeRoute.index = 0;
            nativeRoute.resetParams();
            nativeRoute.setParams.mockClear();
            installAppPaneScopeHostCommonModuleMocks();
        });
        const address = { workspaceRefId: 'project-a', serverId: 'home-a' };
        const folder = { key: 'folder', name: 'code', params: { ...address, codeKind: 'folder', codePath: 'docs' } };
        const fileA = { key: 'a', name: 'code', params: { ...address, initialFile: 'docs/a.ts', __projectFileBackTo: folder.key, fileOpenAs: 'preview' } };
        const fileB = { key: 'b', name: 'code', params: { ...address, initialFile: 'docs/b.ts', __projectFileBackTo: fileA.key, fileOpenAs: 'preview' } };
        const view = () => <AppPaneProvider>{nativeRoute.routes.map((route, index) =>
            <DestinationInstanceHost key={route.key} tabId={route.key} stackOwned
                ref={{ kind: 'project', params: route.params }} pathname="/projects/project-a/code"
                focused={nativeRoute.index === index} visible={nativeRoute.index === index}>
                <Body />
            </DestinationInstanceHost>,
        )}</AppPaneProvider>;
        nativeRoute.routes = [folder];
        const screen = await renderScreen(view());
        const probe = () => screen.root.findAllByType(ProjectResourceProbe)[nativeRoute.index]!.props;
        const push = async (route: typeof fileA) => {
            nativeRoute.routes.push(route);
            nativeRoute.index += 1;
            await screen.update(view());
        };
        const goBack = async () => {
            if (back === 'close Details') {
                await act(async () => { probe().hide(); });
            } else {
                nativeRoute.index -= 1;
            }
            nativeRoute.routes = nativeRoute.routes.slice(0, nativeRoute.index + 1);
            await screen.update(view());
        };
        await push(fileA);
        expect(probe()).toMatchObject({ activeFile: 'file:docs/a.ts', detailsIsOpen: true });
        await push(fileB);
        expect(probe()).toMatchObject({ activeFile: 'file:docs/b.ts', detailsIsOpen: true });
        await goBack();
        expect(nativeRoute.routes[nativeRoute.index]).toBe(fileA);
        expect(probe()).toMatchObject({ activeFile: 'file:docs/a.ts', detailsIsOpen: true });
        await goBack();
        expect(nativeRoute.routes[nativeRoute.index]).toBe(folder);
        expect(probe().detailsIsOpen).toBe(false);
        expect(nativeRoute.setParams).not.toHaveBeenCalled();
    });

    it('keeps a stash open while another screen covers the native Project, and closes it for a new Project page', async () => {
        installAppPaneScopeHostCommonModuleMocks({ getPlatformOS: () => 'android', getDimensions: () => ({ width: 393, height: 873 }) });
        onTestFinished(() => {
            nativeRoute.routes = [];
            nativeRoute.index = 0;
            nativeRoute.resetParams();
            nativeRoute.setParams.mockClear();
            installAppPaneScopeHostCommonModuleMocks();
        });
        const changes = { key: 'changes', name: 'changes', params: { workspaceRefId: 'project-a', serverId: 'home-a' } };
        const code = { ...changes, key: 'code', name: 'code' };
        nativeRoute.routes = [changes];
        const view = (focused: string, pages: string[]) => <AppPaneProvider>{pages.map(key =>
            <DestinationInstanceHost key={key} tabId={key} stackOwned ref={{ kind: 'project', params: changes.params }}
                pathname={`/projects/project-a/${key}`} focused={focused === key} visible={focused === key}>
                <Body />
            </DestinationInstanceHost>)}</AppPaneProvider>;
        const screen = await renderScreen(view('changes', ['changes']));
        const probe = () => screen.root.findAllByType(ProjectResourceProbe)[0]!.props;
        await act(async () => { probe().openStash(); });
        await screen.update(view('session', ['changes']));
        await screen.update(view('changes', ['changes']));
        expect(probe()).toMatchObject({ activeFile: 'scmStash', detailsIsOpen: true });
        nativeRoute.routes = [changes, code];
        nativeRoute.index = 1;
        await screen.update(view('code', ['changes', 'code']));
        expect(probe().detailsIsOpen).toBe(false);
    });

    it('uses the native Project Back button to uncover its stash before closing Details', async () => {
        installAppPaneScopeHostCommonModuleMocks({ getPlatformOS: () => 'android', getDimensions: () => ({ width: 393, height: 873 }) });
        onTestFinished(() => {
            nativeRoute.routes = [];
            nativeRoute.index = 0;
            nativeRoute.resetParams();
            nativeRoute.setParams.mockClear();
            installAppPaneScopeHostCommonModuleMocks();
        });
        const address = { workspaceRefId: 'project-a', serverId: 'home-a' };
        const stash = { key: 'stash', name: 'changes', params: { ...address, details: 'scmStash' } };
        const file = { key: 'file', name: 'code', params: {
            ...address, initialFile: 'alpha.txt', __projectFileBackTo: stash.key,
        } };
        nativeRoute.routes = [stash, file];
        nativeRoute.index = 1;
        const screen = await renderScreen(<AppPaneProvider><Body nativeBack /></AppPaneProvider>);
        const probe = () => screen.root.findByType(ProjectResourceProbe).props;
        expect(probe()).toMatchObject({ activeFile: 'file:alpha.txt', detailsIsOpen: true });
        await screen.pressByTestIdAsync('project-back');
        expect(nativeRoute.routes[nativeRoute.index]).toBe(stash);
        expect(probe()).toMatchObject({ activeFile: 'file:alpha.txt', detailsIsOpen: true });
        await screen.update(<AppPaneProvider><Body nativeBack /></AppPaneProvider>);
        expect(probe()).toMatchObject({ activeFile: 'scmStash', detailsIsOpen: true });
        await screen.pressByTestIdAsync('project-back');
        expect(probe().detailsIsOpen).toBe(false);
    });

    it.each(['same checkout', 'another checkout', 'another Project', 'another screen', 'same-screen replacement', 'superseded predecessor', 'no previous page'] as const)(
        'dismisses a native Code file with %s', async origin => {
        installAppPaneScopeHostCommonModuleMocks({ getPlatformOS: () => 'android', getDimensions: () => ({ width: 393, height: 873 }) });
        onTestFinished(() => {
            nativeRoute.routes = [];
            nativeRoute.index = 0;
            nativeRoute.resetParams();
            nativeRoute.setParams.mockClear();
            installAppPaneScopeHostCommonModuleMocks();
        });
        const address = { workspaceRefId: 'project-a', serverId: 'home-a' };
        const shouldPop = origin !== 'same-screen replacement' && origin !== 'superseded predecessor' && origin !== 'no previous page';
        const folder = { key: 'source', name: origin === 'another screen' ? 'changes' : 'code',
            params: { ...address, ...origin === 'another Project' && { workspaceRefId: 'another-project' }, codeKind: 'folder', codePath: 'docs',
                ...(origin === 'another checkout' ? { worktreeId: 'other-checkout' } : {}) } };
        const file = { key: 'file', name: 'code', params: { ...address, initialFile: 'docs/guide.ts',
            ...(shouldPop ? { __projectFileBackTo: folder.key }
                : origin === 'superseded predecessor' ? { __projectFileBackTo: 'old-source' } : {}) } };
        nativeRoute.routes = origin === 'no previous page' ? [file] : [folder, file];
        nativeRoute.index = nativeRoute.routes.length - 1;
        const screen = await renderScreen(<AppPaneProvider><Body /></AppPaneProvider>);
        const probe = () => screen.root.findByType(ProjectResourceProbe).props;
        expect(probe().detailsIsOpen).toBe(true);
        await act(async () => { probe().hide(); });
        expect(probe().detailsIsOpen).toBe(false);
        if (shouldPop) {
            expect(nativeRoute.routes[nativeRoute.index]).toBe(folder);
            expect(nativeRoute.setParams).not.toHaveBeenCalled();
        } else {
            expect(nativeRoute.routes[nativeRoute.index]).toBe(file);
            expect(nativeRoute.setParams).toHaveBeenCalledWith(expect.objectContaining({ initialFile: undefined }));
        }
    });
    it('opens the dropped guest file in the moved Project pane beside a Session', async () => {
        const scope = { serverId: 'home-a', accountId: 'account-a' };
        const guest = { v: 2, kind: 'managed', id: 'guest-checkout', serverId: scope.serverId, managedId: 'guest',
            controller: { machineId: 'machine-a', installationId: 'controller' }, rootPath: '/repo', createdAtMs: 1 } as const;
        const workspaceRefs = [acceptedRef, guest];
        const file = 'GUEST-ONLY-RWS-QA-9f3a7c.txt';
        const href = buildWorkspaceFileLink({ path: file,
            target: { kind: 'project', workspaceRefId: guest.id, serverId: guest.serverId, rootPath: guest.rootPath } });
        const catalog = resolveCompactAppDestinations({ pages: [],
            builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        let state = createWorkspaceState({ id: 'session', pinned: false, preview: false,
            target: { kind: 'session', params: { id: 'readiness-probe', ...scope } } });
        let sequence = 0;
        const createId = () => `drop:${++sequence}`;
        const dispatch: Parameters<typeof createWorkspaceNavigationAdapter>[0]['dispatch'] = action => { state = reduceWorkspaceState(state, action); };
        const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog, dispatch,
            createId, transport: { commit: () => {} }, onChange: () => {} });
        const measurement = { availableSizePx: 1200, minimumExistingSizePx: 300 };
        expect(navigation.openHref('/projects/guest-checkout/code?serverId=home-a', {
            mode: 'splitRight', availableSizePx: measurement.availableSizePx, minimumFirstSizePx: measurement.minimumExistingSizePx,
        })).toBe(true);
        const source = navigation.findOpenHref(href)!;
        // The source group keeps another tab, like the retained workspace in QA.
        expect(navigation.openHref('/inbox', { mode: 'newTab', groupId: source.groupId })).toBe(true);
        const item = resolveWorkspaceDestinationEntityItem({ scope, catalog, href, entityItem: buildRepositoryFileDragItem({
            scope, workspace: workspaceScopeFromProject(guest, guest.rootPath), path: file, entryKind: 'file',
        }) });
        if (!item) throw new Error('Expected the guest tree drag item');
        const decision = resolveWorkspaceEntityDrop({ scope, catalog, workspaceRefs, item, ...measurement,
            target: { leafId: 'group:1', placement: 'up' },
            workspace: { ...navigation, active: true, state, catalog,
                back: () => navigation.step(-1), forward: () => navigation.step(1),
                navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }), registerBackStep: () => () => {} },
        });
        if (decision.status !== 'allowed'
            || (decision.effect.actionId !== 'workspace.tabs.open' && decision.effect.actionId !== 'workspace.split')) {
            throw new Error('Expected a split effect');
        }
        const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, createId,
            readCanvas: () => ({ readSplitMeasurement: () => measurement, resizeSplit: () => false }) });
        expect(await execute(decision.effect.actionId, decision.effect.input)).toEqual({ ok: true });
        expect(state.tabs.session.target.kind).toBe('session');
        expect(state.groups[source.groupId].tabIds).not.toContain(source.tabId);
        const tab = state.tabs[state.groups[state.focusedGroupId].activeTabId];
        expect(tab.id).toBe(source.tabId);
        const resolution = resolveWorkspaceRefById(workspaceRefs, tab.target.params.workspaceRefId, tab.target.params.serverId);
        expect(resolution).toMatchObject({ kind: 'resolved', ref: guest });
        const screen = await renderScreen(<AppPaneProvider><DestinationInstanceHost tabId={tab.id}
            ref={tab.target} pathname="/projects/guest-checkout/code" focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
            <Body workspaceRef={resolution.kind === 'resolved' ? resolution.ref : null} />
        </DestinationInstanceHost></AppPaneProvider>);
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs.map((entry: { resource: unknown }) => entry.resource))
            .toMatchObject([{ kind: 'file', path: file }]);
    });

    it('restores the qualified plugin selection without replaying private launch input, and rejects malformed route targets', async () => {
        const companion = { kind: 'plugin', destination: { pluginId: 'acme.preview', localId: 'project-review' }, instanceKey: 'review-a' };
        const renderDestination = (workspaceRef: WorkspaceRefV1 | null, target: unknown = companion) => <AppPaneProvider><DestinationInstanceHost
            tabId="plugin-return" ref={{ kind: 'project', params: { workspaceRefId: 'project-a', serverId: 'home-a',
                rightDestination: JSON.stringify(target) } }}
            pathname="/projects/project-a/overview" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
            <Body workspaceRef={workspaceRef} />
        </DestinationInstanceHost></AppPaneProvider>;
        const screen = await renderScreen(renderDestination(null));
        expect(screen.root.findByType(ProjectResourceProbe).props.right?.isOpen).not.toBe(true);
        await screen.update(renderDestination(acceptedRef));
        expect(screen.root.findByType(ProjectResourceProbe).props.right).toMatchObject({ isOpen: true, selectedDestination: companion });
        await screen.update(renderDestination(acceptedRef, { ...companion, destination: { pluginId: 'acme.other', localId: 'other' }, launchInput: { grant: true } }));
        expect(screen.root.findByType(ProjectResourceProbe).props.right?.selectedDestination).toEqual(companion);
    });
    it('opens the terminal a Project route asks for where a wide window keeps it, never an empty side pane', async () => {
        const screen = await renderScreen(<AppPaneProvider><DestinationInstanceHost tabId="terminal-route"
            ref={{ kind: 'project', params: { workspaceRefId: 'project-a', serverId: 'home-a', right: 'terminal' } }}
            pathname="/projects/project-a/overview" focused visible navigation={{ push: vi.fn(), back: vi.fn(), replace: vi.fn(), setParams: vi.fn() }}>
            <Body /></DestinationInstanceHost></AppPaneProvider>);
        const probe = screen.root.findByType(ProjectResourceProbe).props;
        expect(probe.bottom).toMatchObject({ isOpen: true, activeTabId: 'terminal' });
        expect(probe.right?.isOpen).not.toBe(true);
    });
    it('restores a closed companion destination only after exact checkout admission on a cold return', async () => {
        const renderDestination = (workspaceRef: WorkspaceRefV1 | null, right = 'browser') => <AppPaneProvider><DestinationInstanceHost
            tabId="origin-return" ref={{ kind: 'project', params: { workspaceRefId: 'project-a', serverId: 'home-a', right } }}
            pathname="/projects/project-a/services" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
            <Body workspaceRef={workspaceRef} />
        </DestinationInstanceHost></AppPaneProvider>;
        const screen = await renderScreen(renderDestination(null));
        expect(screen.root.findByType(ProjectResourceProbe).props.right?.isOpen).not.toBe(true);
        await screen.update(renderDestination(acceptedRef));
        expect(screen.root.findByType(ProjectResourceProbe).props.right).toMatchObject({ isOpen: true, activeTabId: 'browser' });
        await screen.update(renderDestination(acceptedRef, 'files'));
        expect(screen.root.findByType(ProjectResourceProbe).props.right).toMatchObject({ isOpen: true, activeTabId: 'files' });
        await screen.update(renderDestination(acceptedRef, 'agents'));
        expect(screen.root.findByType(ProjectResourceProbe).props.right).toMatchObject({ isOpen: true, activeTabId: 'files' });
    });
    it('does not write a resource pane for an ambiguous deep link, then admits the exact qualified checkout', async () => {
        const candidates = [acceptedRef, { ...acceptedRef, serverId: 'home-b' }];
        const resolution = resolveWorkspaceRefById(candidates, 'project-a');
        expect(resolution.kind).toBe('ambiguous');
        const renderDestination = (workspaceRef: WorkspaceRefV1 | null) => <AppPaneProvider><DestinationInstanceHost
            tabId="ambiguous" ref={{ kind: 'project', params: { workspaceRefId: 'project-a', initialFile: 'src/index.ts' } }}
            pathname="/projects/project-a/code" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
            <Body workspaceRef={workspaceRef} />
        </DestinationInstanceHost></AppPaneProvider>;
        const screen = await renderScreen(renderDestination(resolution.kind === 'resolved' ? resolution.ref : null));
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs).toEqual([]);
        const qualified = resolveWorkspaceRefById(candidates, 'project-a', 'home-a');
        if (qualified.kind !== 'resolved') throw new Error('Expected the qualified checkout');
        await act(async () => { screen.update(renderDestination(qualified.ref)); });
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs.map((tab: { key: string }) => tab.key)).toEqual(['file:src/index.ts']);
    });
    it('admits the literal file route without a second normalization in the mounted destination', async () => {
        const path = ' leading /line\nbreak /name ';
        const screen = await renderScreen(<AppPaneProvider><DestinationInstanceHost tabId="literal-file"
            ref={{ kind: 'project', params: { workspaceRefId: 'project-a', initialFile: path } }}
            pathname="/projects/project-a/code" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
            <Body />
        </DestinationInstanceHost></AppPaneProvider>);
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs[0].resource).toEqual({ kind: 'file', path });
    });
    it('changes pages with the actual selected pane resource and captured Home, checkout, dashboard and comparison', async () => {
        const navigations: string[] = [];
        // Project page navigation is the Workspace's own Action; the mounted shell is the boundary that commits the href.
        onTestFinished(registerMountedWorkspaceAction(async request => {
            navigations.push(String((request.input as { href: string }).href));
            return { ok: true };
        }));
        const screen = await renderScreen(<AppPaneProvider><DestinationInstanceHost tabId="selected"
            ref={{ kind: 'project', params: { workspaceRefId: 'project-a', serverId: 'home-a', layoutId: 'selected',
                comparisonId: 'comparison-a', initialFile: 'src/index.ts' } }}
            pathname="/projects/project-a/code" focused visible navigation={{ push: (href) => navigations.push(String(href)),
                replace: () => {}, back: () => {}, setParams: () => {} }}><Body /></DestinationInstanceHost></AppPaneProvider>);
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.selectFile(); });
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.selectPage(); });
        await vi.waitFor(() => expect(navigations).toHaveLength(1));
        const url = new URL(navigations[0], 'https://happier.test');
        expect(url.pathname).toBe('/projects/project-a/changes');
        expect(Object.fromEntries(url.searchParams)).toEqual({ serverId: 'home-a', layoutId: 'selected',
            comparisonId: 'comparison-a', initialFile: 'src/current.ts', worktreeId: 'checkout-a' });
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.closeCurrent(); });
        // Closing the other retained file as well leaves no current resource to carry forward.
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.close(); });
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.selectPage(); });
        await vi.waitFor(() => expect(navigations).toHaveLength(2));
        expect(new URL(navigations[1], 'https://happier.test').searchParams.has('initialFile')).toBe(false);
    });
    it('admits the typed anchor into the real destination pane', async () => {
        const initialResource = { kind: 'file' as const, path: 'src/index.ts', anchorSource: 'diff' as const,
            anchor: { kind: 'range' as const, filePath: 'src/index.ts', startLine: 12, endLine: 14 } };
        const href = buildProjectRouteHref({ workspaceRefId: 'project-a', segment: 'code', activeRootPath: '/repo', defaultRootPath: '/repo', initialResource });
        const params = Object.fromEntries(new URL(href, 'https://happier.test').searchParams);
        expect(readProjectFileRouteTarget(params)).toEqual(initialResource);
        const screen = await renderScreen(<AppPaneProvider><DestinationInstanceHost tabId="anchored"
            ref={{ kind: 'project', params: { workspaceRefId: 'project-a', ...params } }}
            pathname="/projects/project-a/code" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
            <Body />
        </DestinationInstanceHost></AppPaneProvider>);
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs[0].resource).toMatchObject(initialResource);
    });
    it('keeps the destination alive while its initial resource is being admitted', async () => {
        let dismissals = 0;
        await renderScreen(<AppPaneProvider><DestinationInstanceHost tabId="a"
            ref={{ kind: 'project', params: { workspaceRefId: 'project-a', initialFile: 'src/index.ts' } }}
            pathname="/projects/project-a/code" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
            <Body onDismiss={() => { dismissals += 1; }} />
        </DestinationInstanceHost></AppPaneProvider>);
        expect(dismissals).toBe(0);
    });
    it('reapplies raw View after Default when the same file Action focuses the retained Project', async () => {
        const screen = await renderScreen(<ReopenHarness raw />);
        const probe = () => screen.root.findByType(ProjectResourceProbe).props;
        const opener = () => screen.root.findByType('ReopenResource').props;
        // Normalize the initial address through the actual Action/router before repeating it.
        await act(async () => { expect(await opener().open()).toEqual({ ok: true }); });
        const rawParams = opener().params;
        expect(readWorkspaceFileView(probe().tabState['file:docs/retry-guide.pdf']).viewer).toBe('text');
        await act(async () => { probe().selectDefaultViewer(); });
        expect(readWorkspaceFileView(probe().tabState['file:docs/retry-guide.pdf']).viewer).toBe('default');
        expect(opener().params).not.toHaveProperty('fileViewer');
        await act(async () => { expect(await opener().open()).toEqual({ ok: true }); });
        expect(opener().params).toEqual(rawParams);
        expect(probe().tabs).toHaveLength(1);
        expect(readWorkspaceFileView(probe().tabState['file:docs/retry-guide.pdf']).viewer).toBe('text');
    });

    it.each(['remove tab', 'hide pane'] as const)('retires a closed resource address (%s) and reopens the same PDF through the real file Action and navigation owner', async close => {
        const screen = await renderScreen(<ReopenHarness />);
        expect(screen.root.findByType(ProjectResourceProbe).props.initialFile).toBe('docs/retry-guide.pdf');
        await act(async () => {
            const probe = screen.root.findByType(ProjectResourceProbe);
            if (close === 'hide pane') probe.props.hide();
            else probe.props.close('docs/retry-guide.pdf');
        });
        expect(screen.root.findByType(ProjectResourceProbe).props.detailsIsOpen).toBe(false);
        if (close === 'remove tab') expect(screen.root.findByType(ProjectResourceProbe).props.tabs).toEqual([]);
        const closedParams = screen.root.findByType('ReopenResource').props.params;
        await screen.update(<ReopenHarness />);
        expect(screen.root.findByType(ProjectResourceProbe).props.detailsIsOpen).toBe(false);
        await act(async () => { expect(await screen.root.findByType('ReopenResource').props.open()).toEqual({ ok: true }); });
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs.map((tab: { key: string }) => tab.key)).toEqual(['file:docs/retry-guide.pdf']);
        expect(screen.root.findByType(ProjectResourceProbe).props.detailsIsOpen).toBe(true);
        expect(closedParams.initialFile).toBeUndefined();
        expect(closedParams).toMatchObject({ serverId: 'home-a', activeRootPath: '/repo', layoutId: 'layout-a',
            comparisonId: 'comparison-a', right: 'files', codeKind: 'folder', codePath: 'docs' });
        expect(screen.root.findByType('ReopenResource').props.params).toMatchObject({ workspaceRefId: 'project-a', serverId: 'home-a',
            initialFile: 'docs/retry-guide.pdf', activeRootPath: '/repo' });
        await act(async () => { expect(await screen.root.findByType('ReopenResource').props.open({ kind: 'fileLine', startLine: 8 })).toEqual({ ok: true }); });
        expect(readFileTargetAnchorResource(screen.root.findByType(ProjectResourceProbe).props.tabs[0].resource)?.anchor).toEqual({ kind: 'fileLine', startLine: 8 });
    });
    it('projects the remaining selected file when the addressed PDF closes, without reopening it during rerenders', async () => {
        const screen = await renderScreen(<ReopenHarness />);
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.selectAnchoredFile(); });
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.close('docs/retry-guide.pdf'); });
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs.map((tab: { key: string }) => tab.key)).toEqual(['file:src/current.ts']);
        expect(screen.root.findByType('ReopenResource').props.params.initialFile).toBe('src/current.ts');
        expect(readProjectFileRouteTarget(screen.root.findByType('ReopenResource').props.params)).toMatchObject({ kind: 'file', path: 'src/current.ts',
            view: 'view', blame: false, anchor: { kind: 'range', filePath: 'src/current.ts', startLine: 3, endLine: 5 } });
        await screen.update(<ReopenHarness />);
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs.map((tab: { key: string }) => tab.key)).toEqual(['file:src/current.ts']);
        await act(async () => { expect(await screen.root.findByType('ReopenResource').props.open()).toEqual({ ok: true }); });
        expect(screen.root.findByType(ProjectResourceProbe).props.tabs.map((tab: { key: string }) => tab.key)).toContain('file:docs/retry-guide.pdf');
    });
    it('does not replay resource admission and promote the remaining preview when projecting a closed PDF', async () => {
        const screen = await renderScreen(<ReopenHarness />);
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.pinPdf(); });
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.selectPreviewFile(); });
        const readPreview = () => screen.root.findByType(ProjectResourceProbe).props.tabs.find((tab: { key: string }) => tab.key === 'file:src/current.ts');
        expect(readPreview()).toMatchObject({ isPreview: true, isPinned: false });
        await act(async () => { screen.root.findByType(ProjectResourceProbe).props.close('docs/retry-guide.pdf'); });
        expect(screen.root.findByType('ReopenResource').props.params.initialFile).toBe('src/current.ts');
        expect(readPreview()).toMatchObject({ isPreview: true, isPinned: false });
    });
    it('opens the routed resource only inside its destination instance, not a duplicate project pane', async () => {
        const screen = await renderScreen(<AppPaneProvider>{['a', 'b'].map((id) => <DestinationInstanceHost
            key={id} tabId={id} ref={{ kind: 'project', params: { workspaceRefId: 'project-a', ...(id === 'a' ? { initialFile: 'src/index.ts' } : {}) } }}
            pathname="/projects/project-a" focused={id === 'a'} visible navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}><Body /></DestinationInstanceHost>)}</AppPaneProvider>);
        const [first, second] = screen.root.findAllByType(ProjectResourceProbe);
        expect(first.props.tabs.map((tab: { key: string }) => tab.key)).toEqual(['file:src/index.ts']);
        expect(second.props.tabs).toEqual([]);
        expect(first.props.scopeId).not.toBe(second.props.scopeId);
    });
});
