// @vitest-environment jsdom
import { ENTITY_DRAG_DELIVERY_MIME_V1 } from '@happier-dev/protocol/plugins/ui';
import { createThemeFixture } from '@/dev/testkit/fixtures/themeFixtures';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { Item } from '@/components/ui/lists/Item';
import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { StyleSheet } from 'react-native';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));

// The external recycler is replaced; the canonical factory retains its section-list exports.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList'))
    .createLegendListModuleMock({ renderItems: true }));

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const searchResultsTheme = createThemeFixture({
    colors: {
        border: { default: '#ddd' },
        surface: { inset: '#eee' },
        text: {
            link: '#09f',
            primary: '#111',
            secondary: '#999',
        },
    },
});

describe('SearchResultsList', () => {
    it('admits a repository-relative tilde folder from Search as a Composer reference', async () => {
        const workspace = { serverId: 'srv_search_tilde', machineId: 'search-machine', rootPath: '/repo' };
        const { getStorage } = await import('@/sync/domains/state/storage');
        const storage = getStorage().getState();
        const previous = storage.profileScope;
        storage.activateProfileScope({ serverId: workspace.serverId, accountId: 'search-account' });
        const [{ SearchResultsList }, { createEntityDragDropRuntime }, { EntityDragDropLayerProvider }, { resolveComposerEntityDrop }] = await Promise.all([
            import('./SearchResultsList'), import('@/components/ui/treeDragDrop/entityDragDropRuntime'),
            import('@/components/ui/treeDragDrop/entityDragDropHooks'),
            import('@/components/sessions/composer/composerEntityDrop'),
        ]);
        const runtime = createEntityDragDropRuntime();
        const nodes: HTMLElement[] = [];
        const file = { fileType: 'folder' as const, fileName: '~notes', filePath: '', fullPath: '~notes' };
        const screen = await renderScreen(<EntityDragDropLayerProvider layer={0} runtime={runtime}>
            <SearchResultsList theme={searchResultsTheme} searchQuery="notes"
                searchResults={[file]} isSearching={false} onFilePress={vi.fn()} workspaceScope={workspace} />
        </EntityDragDropLayerProvider>, { createNodeMock: () => {
            const element = document.createElement('div');
            nodes.push(element);
            return element;
        } });
        try {
            await vi.waitFor(() => expect(nodes.filter(node => node.draggable)).toHaveLength(1));
            const source = nodes.find(node => node.draggable)!;
            const event = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 });
            const setData = vi.fn();
            Object.defineProperty(event, 'dataTransfer', { value: { setData } });
            await act(async () => { source.dispatchEvent(event); });
            expect(setData).toHaveBeenCalledWith(ENTITY_DRAG_DELIVERY_MIME_V1, '');
            const item = runtime.getSnapshot().item;
            expect(item).toMatchObject({ kind: 'repository-file', entryKind: 'directory' });
            if (!item) throw new Error('Search did not start a carry');
            const ref = { kind: 'newSession', instanceId: 'search-drop' } as const;
            const admission = resolveComposerEntityDrop(item, {
                scope: { serverId: workspace.serverId, accountId: 'search-account' }, ref,
                snapshot: { revision: 1, ref, text: '', references: [], attachments: [], layout: 'wrap',
                    capabilities: { text: true, references: true, attachments: true, submit: true },
                    state: { focused: false, editable: true, submittable: true, submitting: false, running: false } },
                sessions: [], workspace, preview: { verb: 'Mention', target: 'Composer' }, reason: code => code,
            });
            expect(admission.status).toBe('allowed');
            if (admission.status === 'allowed') expect(JSON.stringify(admission.effect.input)).toContain('~notes/');
        } finally {
            await screen.unmount();
            if (previous) storage.activateProfileScope(previous);
            else storage.clearProfileScope();
        }
    });

    it('keeps search results above the shell floating chrome', async () => {
        const { SearchResultsList } = await import('./SearchResultsList');
        const page = <SearchResultsList theme={searchResultsTheme} searchQuery="a" searchResults={[]} isSearching={false} onFilePress={vi.fn()} />;
        const plain = await renderScreen(page);
        const inset = StyleSheet.flatten(plain.tree.findByType('LegendList').props.contentContainerStyle).paddingBottom;
        await plain.unmount();
        const covered = await renderScreen(<SessionCockpitBottomChromeHeightContext.Provider value={84}>{page}</SessionCockpitBottomChromeHeightContext.Provider>);
        expect(StyleSheet.flatten(covered.tree.findByType('LegendList').props.contentContainerStyle).paddingBottom).toBe(inset + 84);
        await covered.unmount();
    });
    it('reports failed or incomplete searches instead of claiming there are no matches', async () => {
        const { SearchResultsList } = await import('./SearchResultsList');
        const props = { theme: searchResultsTheme, searchQuery: 'needle', searchResults: [], isSearching: false, onFilePress: vi.fn() };
        const screen = await renderScreen(<SearchResultsList {...props} searchError onRetry={vi.fn()} />);
        expect(screen.findByTestId('files-search-error')).toBeTruthy();
        expect(screen.findByTestId('files-search-no-results')).toBeFalsy();
        await screen.update(<SearchResultsList {...props} hasMore />);
        expect(screen.findByTestId('files-search-incomplete')).toBeTruthy();
        expect(screen.findByTestId('files-search-no-results')).toBeFalsy();
    });

    it('keeps the mounted result list and rows while a refined query is searching', async () => {
        const { SearchResultsList } = await import('./SearchResultsList');
        const file = { fileType: 'file' as const, fileName: 'a.ts', filePath: 'src/', fullPath: 'src/a.ts' };
        const props = { theme: searchResultsTheme, searchQuery: 'a', searchResults: [file], onFilePress: vi.fn() };
        const screen = await renderScreen(<SearchResultsList {...props} isSearching={false} />);
        const list = screen.tree.findByType('LegendList');
        await screen.update(<SearchResultsList {...props} searchQuery="a.ts" isSearching />);
        expect(screen.tree.findByType('LegendList') === list).toBe(true);
        expect(screen.tree.findAllByType(Item)).toHaveLength(1);
        expect(screen.tree.findAllByType('Text').some(node => React.Children.toArray(node.props.children).includes('files.previousSearchResults'))).toBe(true);
        await screen.update(<SearchResultsList {...props} searchQuery="a.ts" searchResultsQuery="a" isSearching={false} />);
        expect(screen.tree.findAllByType('Text').some(node => React.Children.toArray(node.props.children).includes('files.previousSearchResults'))).toBe(true);
    });

    it('activates matching folders through the reveal callback without opening a file', async () => {
        const { SearchResultsList } = await import('./SearchResultsList');
        const folder = { fileType: 'folder' as const, fileName: 'nested/', filePath: 'src/', fullPath: 'src/nested/' };
        const onFolderPress = vi.fn();
        const onFilePress = vi.fn();
        const screen = await renderScreen(<SearchResultsList theme={searchResultsTheme} searchQuery="nested" searchResults={[folder]} isSearching={false} onFilePress={onFilePress} onFolderPress={onFolderPress} />);
        const item = screen.tree.findByType(Item);
        expect(typeof item.props.onPress).toBe('function');
        await act(async () => { item.props.onPress(); });
        expect(onFolderPress).toHaveBeenCalledWith(folder);
        expect(onFilePress).not.toHaveBeenCalled();
    });

    it('does not render string children under View when searchQuery is empty', async () => {
        const { SearchResultsList } = await import('./SearchResultsList');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<SearchResultsList
                    theme={searchResultsTheme}
                    isSearching={false}
                    searchQuery=""
                    searchResults={[]}
                    onFilePress={vi.fn()}
                />)).tree;

        const views = tree!.findAllByType('View');
        expect(views.length).toBeGreaterThan(0);
        for (const view of views) {
            const children = React.Children.toArray(view.props.children ?? []);
            expect(children.some(child => typeof child === 'string' || typeof child === 'number')).toBe(false);
        }
    }, 60_000);

    it('wires onFilePressPinned to Item.onDoublePress for file results', async () => {
        const { SearchResultsList } = await import('./SearchResultsList');
        const onFilePress = vi.fn();
        const onFilePressPinned = vi.fn();

        const file = {
            fileType: 'file',
            fileName: 'AGENTS.md',
            filePath: '',
            fullPath: 'AGENTS.md',
        } as any;

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<SearchResultsList
                    theme={searchResultsTheme}
                    isSearching={false}
                    searchQuery="AG"
                    searchResults={[file]}
                    onFilePress={onFilePress}
                    onFilePressPinned={onFilePressPinned}
                />)).tree;

        const item = tree!.findByType(Item);
        expect(typeof item.props.onDoublePress).toBe('function');

        act(() => {
            item.props.onDoublePress();
        });

        expect(onFilePressPinned).toHaveBeenCalledTimes(1);
        expect(onFilePressPinned).toHaveBeenCalledWith(file);
        expect(onFilePress).toHaveBeenCalledTimes(0);
    });

    it('renders a single inline repo path label with the directory truncating from the head', async () => {
        const { SearchResultsList } = await import('./SearchResultsList');

        const file = {
            fileType: 'file',
            fileName: '/a.ts',
            filePath: 'src/',
            fullPath: 'src/a.ts',
        } as any;

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<SearchResultsList
                    theme={searchResultsTheme}
                    isSearching={false}
                    searchQuery="a"
                    searchResults={[file]}
                    onFilePress={vi.fn()}
                />)).tree;

        const item = tree!.findByType(Item);
        expect(React.isValidElement(item.props.title)).toBe(true);
        expect(item.props.rightElement).toBeNull();
        const title = item.props.title;
        expect(title.props.filePath).toBe('src/');
        expect(title.props.fileName).toBe('/a.ts');
        expect(title.props.nameMaxWidth).toBe(220);
    });
});
