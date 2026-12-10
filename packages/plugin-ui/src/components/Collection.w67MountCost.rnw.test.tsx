import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Text } from 'react-native';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { useHappierCollection } from '../presentation/collection/useCollection.js';
import { HostCollection as Collection, type CollectionAnatomy } from './Collection.js';

type Entry = Readonly<{ id: string; title: string; status: string }>;
const ENTRIES: readonly Entry[] = [
    { id: 'a', title: 'Alpha', status: 'ready' },
    { id: 'b', title: 'Beta', status: 'ready' },
];

function Harness(props: Readonly<{
    presentation: 'list' | 'table';
    scroll?: 'page' | 'self';
    anatomy: CollectionAnatomy<Entry>;
    onCommit?: () => void;
}>) {
    const model = useHappierCollection({
        items: ENTRIES,
        keyOf: (entry) => entry.id,
        openKey: null,
        onOpenChange: () => {},
    });
    const inner = (
        <Collection
            model={model}
            anatomy={props.anatomy}
            accessibilityLabel="W67 Collection"
            presentation={props.presentation}
            detail="none"
            scroll={props.scroll}
            minListWidth={240}
            minDetailWidth={400}
            preferredListRatio={0.3}
            testID="w67-col"
        />
    );
    if (!props.onCommit) return inner;
    return (
        <React.Profiler id="w67-col-profiler" onRender={() => { props.onCommit!(); }}>
            {inner}
        </React.Profiler>
    );
}

function mountCollection(node: React.ReactElement) {
    const context = createSurfaceContext({ reducedMotion: false });
    const hostApi = createHostApiStub(context);
    return mountThroughReactNativeWeb(
        <PluginUiProviderInternal
            context={context}
            hostApi={hostApi}
            presentationHost={{
                renderMarkdown: () => null,
                renderCodeBlock: () => null,
                renderPopover: () => null,
                renderIcon: () => null,
            }}
        >
            {node}
        </PluginUiProviderInternal>,
    );
}

describe('W67-WEB-A13-FLAMES P1-W66-3 Collection mount layout-read & commit-cascade cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('T7a: page-scrolled simple list Collection performs 0 synchronous offsetWidth forced reflows on web mount and renders rows immediately', () => {
        const offsetWidthSpy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
        const offsetHeightSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
        const anatomy: CollectionAnatomy<Entry> = {
            glyph: () => null,
            title: (entry) => entry.title,
            accessibilityLabel: (entry) => entry.title,
            testID: (entry) => `row:${entry.id}`,
            columnTitles: { title: 'Item' },
        };

        const view = mountCollection(<Harness presentation="list" scroll="page" anatomy={anatomy} />);
        try {
            expect(view.container.querySelector('[data-testid="row:a"]')).not.toBeNull();
            expect(view.container.querySelector('[data-testid="row:b"]')).not.toBeNull();
            // Before fix: Collection.tsx:2625 forces a synchronous offsetWidth reflow on mount even for simple page-scrolled lists!
            expect(offsetWidthSpy).toHaveBeenCalledTimes(0);
            expect(offsetHeightSpy).toHaveBeenCalledTimes(0);
        } finally {
            view.unmount();
        }
    });

    it('T7b: table Collection mounts each row once in table geometry in <= 2 commits (eliminating redundant empty post-measure commits)', () => {
        const offsetWidthSpy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1440);
        const offsetHeightSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);

        const rowMounts = new Map<string, number>();
        function CountedGlyph({ id }: { id: string }) {
            React.useLayoutEffect(() => {
                rowMounts.set(id, (rowMounts.get(id) ?? 0) + 1);
            }, [id]);
            return <Text>•</Text>;
        }
        const anatomy: CollectionAnatomy<Entry> = {
            glyph: (entry) => <CountedGlyph id={entry.id} />,
            title: (entry) => entry.title,
            where: (entry) => entry.status,
            accessibilityLabel: (entry) => entry.title,
            testID: (entry) => `row:${entry.id}`,
            columnTitles: { title: 'Entry', where: 'Status' },
        };

        let commitCount = 0;
        const view = mountCollection(
            <Harness presentation="table" anatomy={anatomy} onCommit={() => { commitCount += 1; }} />,
        );
        try {
            expect(view.container.querySelector('[data-testid="row:a"]')).not.toBeNull();
            expect([...rowMounts.values()]).toEqual([1, 1]);
            expect(offsetWidthSpy).toHaveBeenCalled();
            expect(offsetHeightSpy).toHaveBeenCalled();
            // Before fix: 4 commits (mount -> setSize -> setView -> setRowsReleased)!
            expect(commitCount).toBeLessThanOrEqual(2);
        } finally {
            view.unmount();
        }
    });
});
