import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createHappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { useCollectionRowSelection } from './useCollectionRowSelection';
import { CollectionRowSelectionScope } from './CollectionRowSelectionScope';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
afterEach(standardCleanup);

type Store = ReturnType<typeof createHappierListMultiSelectionStore>;
function Row({ store, id }: { store: Store; id: string }) {
    const selection = useCollectionRowSelection(store, id);
    return React.createElement('Row', { testID: id, ...selection, ref: selection.pressableRef });
}

describe('core collection row selection', () => {
    it('lets idle Escape reach the containing surface, then clears an active selection', async () => {
        const store = createHappierListMultiSelectionStore({ scopeKey: 'test', visibleOrderedKeys: ['a', 'b'] });
        const screen = await renderScreen(<Row store={store} id="a" />);
        const preventDefault = vi.fn();
        await act(async () => screen.findByTestId('a')!.props.onKeyDown({ key: 'Escape', preventDefault }));
        expect(preventDefault).not.toHaveBeenCalled();
        await act(async () => store.toggle('a'));
        await act(async () => screen.findByTestId('a')!.props.onKeyDown({ key: 'Escape', preventDefault }));
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(store.getSnapshot().selectedKeys.size).toBe(0);
    });

    it('extends through eligible rows and keeps the moving end on the selected target', async () => {
        const store = createHappierListMultiSelectionStore({ scopeKey: 'test',
            visibleOrderedKeys: ['a', 'locked', 'b', 'c'], eligibleKeys: ['a', 'b', 'c'] });
        const screen = await renderScreen(<Row store={store} id="a" />);
        await act(async () => screen.findByTestId('a')!.props.onFocus());
        await act(async () => screen.findByTestId('a')!.props.onKeyDown({ key: 'ArrowDown', shiftKey: true, preventDefault: vi.fn() }));
        expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'b']);
        expect(store.getSnapshot().focusedKey).toBe('b');
        // The original DOM row can receive another key while its virtualized target mounts.
        await act(async () => screen.findByTestId('a')!.props.onKeyDown({ key: 'ArrowDown', shiftKey: true, preventDefault: vi.fn() }));
        expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'b', 'c']);
        expect(store.getSnapshot().focusedKey).toBe('c');
        // Toggling the last picks clears the anchor while retaining the logical cursor.
        await act(async () => { store.toggle('a'); store.toggle('b'); store.toggle('c'); });
        await act(async () => store.setFocusedKey('b'));
        await act(async () => screen.findByTestId('a')!.props.onKeyDown({ key: 'ArrowDown', shiftKey: true, preventDefault: vi.fn() }));
        expect([...store.getSnapshot().selectedKeys]).toEqual(['b', 'c']);
    });

    it('reveals an unmounted range target and focuses it once its real row mounts', async () => {
        const store = createHappierListMultiSelectionStore({ scopeKey: 'test', visibleOrderedKeys: ['a', 'b', 'c'] });
        const reveal = vi.fn();
        const focused: string[] = [];
        const rows = (keys: readonly string[]) => <CollectionRowSelectionScope store={store} onReveal={reveal}>
            {keys.map(id => <Row key={id} store={store} id={id} />)}
        </CollectionRowSelectionScope>;
        const screen = await renderScreen(rows(['a']), { createNodeMock: element => ({
            focus: () => { if (typeof element.props.testID === 'string') focused.push(element.props.testID); },
        }) });
        await act(async () => screen.findByTestId('a')!.props.onFocus());
        await act(async () => screen.findByTestId('a')!.props.onKeyDown({ key: 'ArrowDown', shiftKey: true, preventDefault: vi.fn() }));
        expect(reveal).toHaveBeenCalledExactlyOnceWith('b');
        expect(focused).toEqual([]);
        await screen.update(rows(['a', 'b']));
        expect(focused).toEqual(['b']);
        expect(store.getSnapshot().focusedKey).toBe('b');
        // A normal redraw must never pull focus back from a nested control.
        await screen.update(rows(['a', 'b']));
        expect(focused).toEqual(['b']);
        await act(async () => screen.findByTestId('b')!.props.onKeyDown({ key: 'ArrowDown', shiftKey: true, preventDefault: vi.fn() }));
        expect(reveal).toHaveBeenLastCalledWith('c');
        // Pointer focus supersedes an in-flight virtualized move.
        await act(async () => screen.findByTestId('a')!.props.onFocus());
        await screen.update(rows(['a', 'b', 'c']));
        expect(focused).toEqual(['b']);
        expect(store.getSnapshot().focusedKey).toBe('a');
    });


    it('builds only the requested far Workflow row and focuses it through its retained window', async () => {
        const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
        const { CollectionRowSelectionWindow } = await import('./CollectionRowSelectionWindow');
        const store = createHappierListMultiSelectionStore({ scopeKey: 'test', visibleOrderedKeys: ['a', 'b', 'c', 'd'] });
        // The native layout boundary has not measured far rows on this first frame.
        const tracker = {
            onScroll: () => {}, onLayout: () => {}, onContentSizeChange: () => {},
            subscribe: () => () => {}, getWindow: () => ({ top: 0, bottom: 100 }),
            measureSpan: () => new Promise<never>(() => {}),
            invalidateLayout: () => {}, getLayoutRevision: () => 0,
        };
        const focused: string[] = [];
        const screen = await renderScreen(<PluginUiScrollActivityProvider tracker={tracker}>
            <CollectionRowSelectionScope store={store}>
                {['a', 'b', 'c', 'd'].map((id, index) => <CollectionRowSelectionWindow key={id} id={id}
                    testID={`window:${id}`} pinned={false} estimatedTop={index * 1000} estimatedHeight={40}>
                    <Row store={store} id={id} />
                </CollectionRowSelectionWindow>)}
            </CollectionRowSelectionScope>
        </PluginUiScrollActivityProvider>, { createNodeMock: element => ({
            focus: () => { if (typeof element.props.testID === 'string') focused.push(element.props.testID); },
        }) });
        expect(['a', 'b', 'c', 'd'].filter(id => screen.findByTestId(id))).toEqual(['a']);
        await act(async () => screen.findByTestId('a')!.props.onFocus());
        await act(async () => screen.findByTestId('a')!.props.onKeyDown({ key: 'ArrowDown', shiftKey: true, preventDefault: vi.fn() }));
        expect(focused).toEqual(['b']);
        expect(['a', 'b', 'c', 'd'].filter(id => screen.findByTestId(id))).toEqual(['a', 'b']);
    });

});
