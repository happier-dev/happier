import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { HappierMaterialRoleProvider } from '@happier-dev/plugin-ui/presentation';
import { UnifiedDiffFoldToggleRow } from './happier/UnifiedDiffFoldToggleRow';
import { installCodeDiffCommonModuleMocks } from './codeDiffTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const diffViewerSpy = vi.fn();
let legendListMockState: { props: any | null } | null = null;

function getLegendListProps() {
    expect(legendListMockState?.props).toBeTruthy();
    return legendListMockState!.props;
}

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    if (style && typeof style === 'object') {
        return style as Record<string, unknown>;
    }
    return {};
}

const legendScrollToIndex = vi.fn();
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(),
        renderItems: false,
        refHandle: { scrollToIndex: legendScrollToIndex },
        onCommit: props => {
            legendListMockState = legendListMockState ?? { props: null };
            legendListMockState.props = props;
        },
    }).module;
});

installCodeDiffCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            useWindowDimensions: () => ({ width: 1200, height: 800 }),
            Dimensions: { get: () => ({ width: 1200, height: 800, scale: 1, fontScale: 1 }) },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock();
    },
});

vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
}));

vi.mock('@/components/ui/code/diff/pierre/PierreScrollRootVirtualizerProvider', () => ({
    PierreScrollRootVirtualizerProvider: (props: any) => React.createElement(React.Fragment, null, props.children),
}));

vi.mock('@/components/ui/code/diff/DiffViewer', () => ({
    DiffViewer: (props: any) => {
        diffViewerSpy(props);
        return React.createElement('DiffViewer', props);
    },
}));

vi.mock('@/components/ui/code/diff/useInlineDiffVirtualizationThresholds', () => ({
    useInlineDiffVirtualizationThresholds: () => ({ lineThreshold: 50_000, byteThreshold: 100 }),
}));

// Collect the real owner after boundary setup, before interaction deadlines begin.
await import('./DiffFilesListView');

describe('DiffFilesListView', () => {
    it('keeps the folded-lines control translucent while retaining expansion', async () => {
        const onPressExpand = vi.fn();
        const screen = await renderScreen(<HappierMaterialRoleProvider role="content" resolveMaterialColor={() => 'rgba(0, 0, 0, 0.1)'}>
            <UnifiedDiffFoldToggleRow hiddenCount={20} onPressExpand={onPressExpand} />
        </HappierMaterialRoleProvider>);
        const control = screen.findAll(node => typeof node.type === 'string' && typeof node.props.onPress === 'function')[0]!;
        expect(flattenStyle(control.props.style).backgroundColor).toBe('rgba(0, 0, 0, 0.1)');
        await act(async () => control.props.onPress());
        expect(onPressExpand).toHaveBeenCalledOnce();
    });
    it('keeps file navigation coats translucent while preserving open actions and diff content', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        const onOpenFile = vi.fn();
        const screen = await renderScreen(<HappierMaterialRoleProvider role="content" resolveMaterialColor={() => 'rgba(0, 0, 0, 0.1)'}>
            <DiffFilesListView files={[{ key: 'glass', filePath: 'a.ts', added: 1, removed: 0, kind: 'new', unifiedDiff: '+exact\n' }]}
                expandedKeys={new Set(['glass'])} onToggleExpanded={() => {}} canRenderInlineDiffs wrapLines showLineNumbers showPrefix onOpenFile={onOpenFile} />
        </HappierMaterialRoleProvider>);
        const open = screen.findByTestId('diff-files-open:glass')!;
        for (const hovered of [false, true]) expect(flattenStyle(open.props.style({ hovered, pressed: false })).backgroundColor).toBe('rgba(0, 0, 0, 0.1)');
        await act(async () => open.props.onPress());
        expect(onOpenFile).toHaveBeenCalledWith('a.ts');
        expect(diffViewerSpy).toHaveBeenCalledWith(expect.objectContaining({ unifiedDiff: '+exact\n' }));
    });
    it('renders a virtualized file list when requested', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        legendListMockState = null;

        const files: any[] = [
            {
                key: 'k1',
                filePath: 'src/a.ts',
                added: 1,
                removed: 0,
                unifiedDiff: 'a\n',
                oldText: null,
                newText: null,
                kind: null,
            },
        ];

        await renderScreen(<DiffFilesListView
                    files={files}
                    expandedKeys={new Set()}
                    onToggleExpanded={() => {}}
                    canRenderInlineDiffs={true}
                    wrapLines={true}
                    showLineNumbers={true}
                    showPrefix={true}
                    virtualizeFileList
                />);

        expect(getLegendListProps()).toBeTruthy();
    });

    it('renders intrinsic native diff file lists without mounting a bounded virtualized list', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        const { Platform } = await import('react-native');
        const previousOS = Platform.OS;
        const previousSelect = Platform.select;
        legendListMockState = null;

        try {
            (Platform as unknown as { OS: string; select: (options: any) => unknown }).OS = 'ios';
            (Platform as unknown as { OS: string; select: (options: any) => unknown }).select = (options: any) => (
                options?.ios ?? options?.native ?? options?.default ?? options?.web ?? options?.android
            );

            const screen = await renderScreen(<DiffFilesListView
                        files={[
                            {
                                key: 'k1',
                                filePath: 'src/a.ts',
                                added: 1,
                                removed: 0,
                                unifiedDiff: 'a\n',
                                oldText: null,
                                newText: null,
                                kind: null,
                            },
                            {
                                key: 'k2',
                                filePath: 'src/b.ts',
                                added: 2,
                                removed: 1,
                                unifiedDiff: 'b\n',
                                oldText: null,
                                newText: null,
                                kind: null,
                            },
                        ] as any}
                        expandedKeys={new Set()}
                        onToggleExpanded={() => {}}
                        canRenderInlineDiffs={true}
                        wrapLines={true}
                        showLineNumbers={true}
                        showPrefix={true}
                        virtualizeFileList
                        virtualizedListLayout="intrinsic"
                    />);

            expect(screen.findAllByType('LegendList' as any)).toHaveLength(0);
            expect(screen.findAllByType('FlatList' as any)).toHaveLength(0);
            expect(screen.getTextContent()).toContain('a.ts');
            expect(screen.getTextContent()).toContain('b.ts');
        } finally {
            (Platform as unknown as { OS: string; select: (options: any) => unknown }).OS = previousOS;
            (Platform as unknown as { OS: string; select: (options: any) => unknown }).select = previousSelect;
        }
    });

    it('reads leading rows before the files in one virtualized list while files keep their own index space', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        legendListMockState = null;
        legendScrollToIndex.mockClear();
        const files: any[] = ['a', 'b'].map((name) => ({ key: name, filePath: `src/${name}.ts`, added: 1, removed: 0, unifiedDiff: 'x\n' }));
        const fileRows: Array<{ key: string; index: number }> = [];
        const viewable: any[] = [];
        const leadingViewable: boolean[] = [];
        const ref = React.createRef<any>();
        await renderScreen(<DiffFilesListView ref={ref} files={files} expandedKeys={new Set()} onToggleExpanded={() => {}}
            canRenderInlineDiffs wrapLines showLineNumbers showPrefix virtualizeFileList
            leadingRows={{ keys: ['i0', 'i1', 'i2'], render: (index) => React.createElement('IndexRow', { testID: `index-row:${index}` }),
                onViewableChange: (value) => leadingViewable.push(value) }}
            onViewableItemsChanged={(info: any) => viewable.push(info)}
            renderFileRow={({ file, index }: any) => { fileRows.push({ key: file.key, index }); return React.createElement('FileRow'); }} />);
        const props = getLegendListProps();
        expect(props.data.map((item: any) => props.keyExtractor(item))).toHaveLength(5);
        expect(props.data.slice(0, 3).map((item: any, index: number) => props.getItemType(item, index))).toEqual(['leading', 'leading', 'leading']);
        const rendered = await renderScreen(<>{props.renderItem({ item: props.data[1], index: 1 })}{props.renderItem({ item: props.data[4], index: 4 })}</>);
        expect(rendered.findByTestId('index-row:1')).toBeTruthy();
        expect(fileRows).toEqual([{ key: 'b', index: 1 }]);
        await act(async () => props.onViewableItemsChanged({
            viewableItems: [2, 3].map((index) => ({ index, item: props.data[index], key: props.keyExtractor(props.data[index]), isViewable: true })),
            changed: [],
        }));
        expect(leadingViewable).toEqual([true]);
        expect(viewable.at(-1).viewableItems.map((token: any) => [token.index, token.item.key])).toEqual([[0, 'a']]);
        await act(async () => props.onViewableItemsChanged({
            viewableItems: [{ index: 4, item: props.data[4], key: props.keyExtractor(props.data[4]), isViewable: true }], changed: [],
        }));
        expect(leadingViewable).toEqual([true, false]);
        ref.current.scrollToIndex({ index: 1, animated: false });
        expect(legendScrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index: 4 }));
    });

    it('gives the recycler the known height of each leading row before it is drawn, and leaves file rows to measured averages', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        legendListMockState = null;
        const files: any[] = [{ key: 'a', filePath: 'src/a.ts', added: 1, removed: 0, unifiedDiff: 'x\n' }];
        await renderScreen(<DiffFilesListView files={files} expandedKeys={new Set()} onToggleExpanded={() => {}}
            canRenderInlineDiffs wrapLines showLineNumbers showPrefix virtualizeFileList
            leadingRows={{ keys: ['i0', 'i1'], render: () => null, estimatedSize: (index) => (index === 1 ? 39 : 28) }} />);
        const props = getLegendListProps();
        // Unmeasured offsets (a restored scroll position, a far jump) count leading rows at their real height.
        expect(props.data.map((item: any, index: number) => props.getEstimatedItemSize?.(item, index, props.getItemType(item, index))))
            .toEqual([28, 39, undefined]);
    });

    it('configures LegendList with stable virtualization defaults', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        legendListMockState = null;

        await renderScreen(<DiffFilesListView
                files={[{
                    key: 'k1',
                    filePath: 'src/a.ts',
                    added: 1,
                    removed: 0,
                    unifiedDiff: 'a\n',
                } as any]}
                expandedKeys={new Set()}
                onToggleExpanded={() => {}}
                canRenderInlineDiffs={true}
                wrapLines={true}
                showLineNumbers={true}
                showPrefix={true}
                virtualizeFileList
            />);

        const listProps = getLegendListProps();
        expect(typeof listProps.drawDistance).toBe('number');
        expect(Number.isFinite(listProps.drawDistance)).toBe(true);
        expect(listProps.drawDistance).toBeGreaterThan(0);
        expect(listProps.drawDistance).toBe(1600);
        expect(listProps.overrideItemLayout).toBeUndefined();
        expect(typeof listProps.getItemType).toBe('function');
        expect(typeof listProps.estimatedItemSize).toBe('number');
        expect(Number.isFinite(listProps.estimatedItemSize)).toBe(true);
        expect(listProps.estimatedItemSize).toBeGreaterThan(0);
    });

    it('allows callers to reduce LegendList draw distance for dense review lists', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        legendListMockState = null;

        await renderScreen(<DiffFilesListView
                files={[{
                    key: 'k1',
                    filePath: 'src/a.ts',
                    added: 1,
                    removed: 0,
                    unifiedDiff: 'a\n',
                } as any]}
                expandedKeys={new Set()}
                onToggleExpanded={() => {}}
                canRenderInlineDiffs={true}
                wrapLines={true}
                showLineNumbers={true}
                showPrefix={true}
                virtualizeFileList
                drawDistanceMultiplier={0.75}
            />);

        expect(getLegendListProps().drawDistance).toBe(600);
    });

    it('forwards web-supported scroll handlers to the underlying list when virtualized', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        legendListMockState = null;

        const onScroll = vi.fn();
        const onLayout = vi.fn();
        const onContentSizeChange = vi.fn();

        await renderScreen(<DiffFilesListView
                files={[{
                    key: 'k1',
                    filePath: 'src/a.ts',
                    added: 1,
                    removed: 0,
                    unifiedDiff: 'a\n',
                }]}
                expandedKeys={new Set()}
                onToggleExpanded={() => {}}
                canRenderInlineDiffs={true}
                wrapLines={true}
                showLineNumbers={true}
                showPrefix={true}
                virtualizeFileList
                onScroll={onScroll}
                onLayout={onLayout}
                onContentSizeChange={onContentSizeChange}
            />);

        const listProps = getLegendListProps();
        expect(listProps.onScroll).toBe(onScroll);
        expect(listProps.onLayout).toBe(onLayout);
        expect(listProps.onContentSizeChange).toBeUndefined();
    });

    it('drives the pane header shade only as the pane body (bounded), never as a list embedded in other content', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        const { PaneHeaderScrollScope, PaneHeaderShade } = await import('@/components/appShell/panes/paneHeaderScroll');
        const { StyleSheet } = await import('react-native');
        const shadeOpacity = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
            const opacity = StyleSheet.flatten(screen.findHostByTestId('pane-header-shade')!.props.style)?.opacity as unknown;
            return typeof opacity === 'number' ? opacity : (opacity as { __getValue(): number }).__getValue();
        };
        for (const layout of ['bounded', 'intrinsic'] as const) {
            legendListMockState = null;
            const onScroll = vi.fn();
            const screen = await renderScreen(<PaneHeaderScrollScope>
                <PaneHeaderShade />
                <DiffFilesListView
                    files={[{ key: 'k1', filePath: 'src/a.ts', added: 1, removed: 0, unifiedDiff: 'a\n' }]}
                    expandedKeys={new Set()} onToggleExpanded={() => {}} canRenderInlineDiffs wrapLines showLineNumbers showPrefix
                    virtualizeFileList virtualizedListLayout={layout} onScroll={onScroll}
                />
            </PaneHeaderScrollScope>);
            const event = { nativeEvent: { contentOffset: { x: 0, y: 12 } } };
            act(() => getLegendListProps().onScroll(event));
            // The caller's own handler still sees every event.
            expect(onScroll).toHaveBeenCalledWith(event);
            expect(shadeOpacity(screen), layout).toBe(layout === 'bounded' ? 1 : 0);
            await screen.unmount();
        }
    });

    it('composes the LegendList web fill style with the caller style when virtualized', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        legendListMockState = null;

        await renderScreen(<DiffFilesListView
                files={[{
                    key: 'k1',
                    filePath: 'src/a.ts',
                    added: 1,
                    removed: 0,
                    unifiedDiff: 'a\n',
                } as any]}
                expandedKeys={new Set()}
                onToggleExpanded={() => {}}
                canRenderInlineDiffs={true}
                wrapLines={true}
                showLineNumbers={true}
                showPrefix={true}
                virtualizeFileList
            />);

        const listProps = getLegendListProps();
        expect(flattenStyle(listProps.style)).toMatchObject({ flex: 1, minHeight: 0, overflowAnchor: 'none' });
    });

    it('keeps virtualized list row plumbing stable across equivalent parent rerenders', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        legendListMockState = null;
        const files = [{
            key: 'k1',
            filePath: 'src/a.ts',
            added: 1,
            removed: 0,
            unifiedDiff: 'a\n',
        } as any];
        const expandedKeys = new Set<string>();
        const onToggleExpanded = vi.fn();

        function Wrapper(props: Readonly<{ tick: number }>) {
            return (
                <>
                    {React.createElement('TickMarker', { value: props.tick })}
                    <DiffFilesListView
                        files={files}
                        expandedKeys={expandedKeys}
                        onToggleExpanded={onToggleExpanded}
                        canRenderInlineDiffs={true}
                        wrapLines={true}
                        showLineNumbers={true}
                        showPrefix={true}
                        virtualizeFileList
                    />
                </>
            );
        }

        const screen = await renderScreen(<Wrapper tick={0} />);
        const before = getLegendListProps();

        await screen.update(<Wrapper tick={1} />);
        const after = getLegendListProps();

        expect(after.keyExtractor).toBe(before.keyExtractor);
        expect(after.renderItem).toBe(before.renderItem);
        expect(after.contentContainerStyle).toBe(before.contentContainerStyle);
        expect(after.style).toStrictEqual(before.style);
    });

    it('enables virtualization when the diff exceeds the byte threshold', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');

        diffViewerSpy.mockClear();

        const files: any[] = [
            {
                key: 'k1',
                filePath: 'src/minified.js',
                added: 1,
                removed: 1,
                unifiedDiff: 'a'.repeat(2_000),
                oldText: null,
                newText: null,
                kind: null,
            },
        ];

        const screen = await renderScreen(<DiffFilesListView
                    files={files}
                    expandedKeys={new Set(['k1'])}
                    onToggleExpanded={() => {}}
                    canRenderInlineDiffs={true}
                    wrapLines={true}
                    showLineNumbers={true}
                    showPrefix={true}
                />);

        expect(diffViewerSpy).toHaveBeenCalledWith(expect.objectContaining({ virtualized: true }));
        const virtualizedContainerStyles = screen.findAll((node) => {
            const style = flattenStyle(node.props?.style);
            return String(node.type) === 'View' && typeof style.maxHeight === 'number' && style.maxHeight > 0;
        }).map((node) => flattenStyle(node.props?.style));
        expect(virtualizedContainerStyles).toHaveLength(1);
        expect(virtualizedContainerStyles[0].height).toBe(virtualizedContainerStyles[0].maxHeight);
    });

    it('uses renderInlineUnifiedDiff override when provided', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');

        diffViewerSpy.mockClear();
        const renderInlineUnifiedDiff = vi.fn(() => React.createElement('CustomInlineDiff'));

        await renderScreen(<DiffFilesListView
                    files={[{
                        key: 'k1',
                        filePath: 'src/a.ts',
                        added: 1,
                        removed: 0,
                        unifiedDiff: 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-foo\n+bar\n',
                        oldText: null,
                        newText: null,
                        kind: null,
                    } as any]}
                    expandedKeys={new Set(['k1'])}
                    onToggleExpanded={() => {}}
                    canRenderInlineDiffs={true}
                    wrapLines={true}
                    showLineNumbers={true}
                    showPrefix={true}
                    renderInlineUnifiedDiff={renderInlineUnifiedDiff}
                />);

        expect(renderInlineUnifiedDiff).toHaveBeenCalledTimes(1);
        expect(diffViewerSpy).toHaveBeenCalledTimes(0);
    });

    it('renders renderInlineUnifiedDiff override even when unifiedDiff is missing', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');

        diffViewerSpy.mockClear();
        const renderInlineUnifiedDiff = vi.fn(() => React.createElement('CustomInlineDiff'));

        await renderScreen(<DiffFilesListView
                    files={[{
                        key: 'k1',
                        filePath: 'src/empty.ts',
                        added: 0,
                        removed: 0,
                        unifiedDiff: undefined,
                        oldText: null,
                        newText: null,
                        kind: null,
                    } as any]}
                    expandedKeys={new Set(['k1'])}
                    onToggleExpanded={() => {}}
                    canRenderInlineDiffs={true}
                    wrapLines={true}
                    showLineNumbers={true}
                    showPrefix={true}
                    renderInlineUnifiedDiff={renderInlineUnifiedDiff}
                />);

        expect(renderInlineUnifiedDiff).toHaveBeenCalledTimes(1);
        expect(diffViewerSpy).toHaveBeenCalledTimes(0);
    });

    it('uses renderFileRow override when provided', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');

        const screen = await renderScreen(<DiffFilesListView
                    files={[{
                        key: 'k1',
                        filePath: 'src/a.ts',
                        added: 1,
                        removed: 0,
                        unifiedDiff: 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-foo\n+bar\n',
                    } as any]}
                    expandedKeys={new Set()}
                    onToggleExpanded={() => {}}
                    canRenderInlineDiffs={true}
                    wrapLines={true}
                    showLineNumbers={true}
                    showPrefix={true}
                    renderFileRow={({ file }: any) => React.createElement('CustomRow', { testID: `custom-row:${file.key}` })}
                />);

        expect(screen.findByTestId('custom-row:k1')).toBeTruthy();
    });

    it.each([
        { key: 'new', filePath: 'new.ts', added: 1, removed: 0, oldText: '', newText: 'after', unifiedDiff: '@@ -0,0 +1 @@\n+after', kind: 'new', expected: 'unified' },
        { key: 'deleted', filePath: 'deleted.ts', added: 0, removed: 1, oldText: 'before', newText: '', unifiedDiff: '@@ -1 +0,0 @@\n-before', kind: 'deleted', expected: 'unified' },
        { key: 'modified', filePath: 'modified.ts', added: 1, removed: 1, oldText: 'before', newText: 'after', unifiedDiff: '@@ -1 +1 @@\n-before\n+after', kind: null, expected: 'default' },
    ] as const)('uses the same presentation with a custom renderer for $key files', async ({ expected, ...file }) => {
        const { DiffFilesListView } = await import('./DiffFilesListView');
        const screen = await renderScreen(<DiffFilesListView
            files={[file]}
            expandedKeys={new Set([file.key])}
            onToggleExpanded={() => {}}
            canRenderInlineDiffs
            wrapLines
            showLineNumbers
            showPrefix
            renderInlineUnifiedDiff={(input) => <React.Fragment>{React.createElement('InlineDiff', {
                testID: `inline-${'presentationStyleOverride' in input ? input.presentationStyleOverride ?? 'default' : 'default'}`,
            })}</React.Fragment>}
        />);
        expect(screen.findByTestId(`inline-${expected}`)).toBeTruthy();
    });

    it('forces unified presentation for new files to avoid empty split columns', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');

        diffViewerSpy.mockClear();

        await renderScreen(<DiffFilesListView
                    files={[{
                        key: 'k1',
                        filePath: 'src/new.ts',
                        added: 10,
                        removed: 0,
                        unifiedDiff: 'diff --git a/src/new.ts b/src/new.ts\n@@ -0,0 +1 @@\n+export const x = 1;\n',
                        oldText: null,
                        newText: null,
                        kind: 'new',
                    } as any]}
                    expandedKeys={new Set(['k1'])}
                    onToggleExpanded={() => {}}
                    canRenderInlineDiffs={true}
                    wrapLines={true}
                    showLineNumbers={true}
                    showPrefix={true}
                />);

        expect(diffViewerSpy).toHaveBeenCalledWith(expect.objectContaining({ presentationStyleOverride: 'unified' }));
    });

    it('calls onOpenFile when pressing the open-file action', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');

        const onOpenFile = vi.fn();
        const onOpenFilePinned = vi.fn();

        const screen = await renderScreen(<DiffFilesListView
                    files={[{
                        key: 'k1',
                        filePath: 'src/a.ts',
                        added: 1,
                        removed: 0,
                        unifiedDiff: 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-foo\n+bar\n',
                        oldText: null,
                        newText: null,
                        kind: null,
                    } as any]}
                    expandedKeys={new Set(['k1'])}
                    onToggleExpanded={() => {}}
                    canRenderInlineDiffs={true}
                    wrapLines={true}
                    showLineNumbers={true}
                    showPrefix={true}
                    onOpenFile={onOpenFile}
                    onOpenFilePinned={onOpenFilePinned}
                />);

        screen.pressByTestId('diff-files-open:k1');

        expect(onOpenFile).toHaveBeenCalledWith('src/a.ts');
        expect(onOpenFilePinned).toHaveBeenCalledTimes(0);
    });

    it('renders the open-file action when callers add the handler after first render', async () => {
        const { DiffFilesListView } = await import('./DiffFilesListView');

        const files = [{
            key: 'k1',
            filePath: 'src/a.ts',
            added: 1,
            removed: 0,
            unifiedDiff: 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-foo\n+bar\n',
            oldText: null,
            newText: null,
            kind: null,
        } as any];
        const onOpenFile = vi.fn();

        function Wrapper() {
            const [openEnabled, setOpenEnabled] = React.useState(false);
            return (
                <>
                    <DiffFilesListView
                        files={files}
                        expandedKeys={new Set()}
                        onToggleExpanded={() => {}}
                        canRenderInlineDiffs={true}
                        wrapLines={true}
                        showLineNumbers={true}
                        showPrefix={true}
                        onOpenFile={openEnabled ? onOpenFile : undefined}
                    />
                    {React.createElement('Pressable' as any, {
                        testID: 'enable-open-file',
                        onPress: () => setOpenEnabled(true),
                    })}
                </>
            );
        }

        const screen = await renderScreen(<Wrapper />);

        expect(screen.findAllByTestId('diff-files-open:k1')).toHaveLength(0);

        await act(async () => {
            screen.pressByTestId('enable-open-file');
        });

        screen.pressByTestId('diff-files-open:k1');

        expect(onOpenFile).toHaveBeenCalledWith('src/a.ts');
    });

});
