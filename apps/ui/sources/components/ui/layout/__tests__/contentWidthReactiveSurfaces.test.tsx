import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { CONTENT_WIDTH_PX_BY_MODE, PAGE_COLUMN_MAX_WIDTH_PX } from '@/components/ui/layout/contentWidthMode';
import { ContainedPageScopeProvider, ListPresentationProvider, PageColumnProvider } from '@/components/ui/lists/listPresentation';
import { ConstrainedScreenContent } from '@/components/ui/layout/ConstrainedScreenContent';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Reactive stand-in for the persisted `uiContentWidthMode` local setting. Surfaces
 * that bake `layout.maxWidth` into a module-scope `StyleSheet.create` factory keep
 * reporting the first-evaluated width no matter how this store changes, which is
 * exactly the regression these cases guard.
 */
const contentWidthSetting = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    const state = { mode: 'compact' as 'compact' | 'medium' | 'full' };
    return {
        state,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        emit: () => {
            for (const listener of listeners) listener();
        },
    };
});

const mountCounts = vi.hoisted(() => ({ constrainedViews: 0 }));

vi.mock('react-native', async () => {
    const ReactModule = await import('react');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: (props: Record<string, unknown> & { children?: React.ReactNode }) => {
            ReactModule.useEffect(() => {
                mountCounts.constrainedViews += 1;
            }, []);
            return ReactModule.createElement('View', props, props.children);
        },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const ReactModule = await import('react');
    const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleMock({
        importOriginal,
        overrides: {
            useLocalSetting: ((key: string) => {
                const mode = ReactModule.useSyncExternalStore(
                    contentWidthSetting.subscribe,
                    () => contentWidthSetting.state.mode,
                    () => contentWidthSetting.state.mode,
                );
                if (key === 'uiContentWidthMode') return mode;
                if (key === 'uiFontScale') return 1;
                return undefined;
            }) as typeof import('@/sync/domains/state/storage')['useLocalSetting'],
        },
    });
});

// Shared presentation reads local settings through the leaf settings read hooks.
vi.mock('@/sync/store/settingsReadHooks', async (importOriginal) => {
    const ReactModule = await import('react');
    return {
        ...await importOriginal<typeof import('@/sync/store/settingsReadHooks')>(),
        useLocalSetting: (key: string) => {
            const mode = ReactModule.useSyncExternalStore(
                contentWidthSetting.subscribe,
                () => contentWidthSetting.state.mode,
                () => contentWidthSetting.state.mode,
            );
            if (key === 'uiContentWidthMode') return mode;
            if (key === 'uiFontScale') return 1;
            return undefined;
        },
    };
});

vi.mock('@/sync/domains/state/storageStore', () => ({
    getStorage: () => ({
        getState: () => ({ localSettings: { uiContentWidthMode: contentWidthSetting.state.mode } }),
    }),
}));

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    if (style && typeof style === 'object') return style as Record<string, unknown>;
    return {};
}

function readConstrainedMaxWidths(screen: Awaited<ReturnType<typeof renderScreen>>): unknown[] {
    return screen
        .findAllByType('View' as never)
        .map((node) => flattenStyle(node.props.style).maxWidth)
        .filter((maxWidth) => maxWidth !== undefined);
}

async function setContentWidthMode(mode: 'compact' | 'medium' | 'full'): Promise<void> {
    await act(async () => {
        contentWidthSetting.state.mode = mode;
        contentWidthSetting.emit();
    });
}

describe('surfaces follow the content-width setting without a reload', () => {
    beforeEach(() => {
        contentWidthSetting.state.mode = 'compact';
        mountCounts.constrainedViews = 0;
    });

    it('keeps a wide page column at its own width whatever the reading-width preference, while floating surfaces follow it', async () => {
        // A wide column holds a grid or a library, not a reading measure, so the reading-width
        // preference does not narrow it; a reading column is already narrower than every preference.
        const page = (
            <ListPresentationProvider value="page">
                <PageColumnProvider value="wide">
                    <ConstrainedScreenContent><></></ConstrainedScreenContent>
                    <ListPresentationProvider value="grouped">
                        <ConstrainedScreenContent><></></ConstrainedScreenContent>
                    </ListPresentationProvider>
                </PageColumnProvider>
                <PageColumnProvider value="reading">
                    <ConstrainedScreenContent><></></ConstrainedScreenContent>
                </PageColumnProvider>
            </ListPresentationProvider>
        );
        const screen = await renderScreen(page);
        expect(readConstrainedMaxWidths(screen)).toEqual([
            PAGE_COLUMN_MAX_WIDTH_PX.wide, CONTENT_WIDTH_PX_BY_MODE.compact, PAGE_COLUMN_MAX_WIDTH_PX.reading,
        ]);
        const mountsAfterFirstPaint = mountCounts.constrainedViews;

        await setContentWidthMode('full');
        expect(readConstrainedMaxWidths(screen)).toEqual([
            PAGE_COLUMN_MAX_WIDTH_PX.wide, Number.POSITIVE_INFINITY, PAGE_COLUMN_MAX_WIDTH_PX.reading,
        ]);
        expect(mountCounts.constrainedViews).toBe(mountsAfterFirstPaint);
    });

    it('gives a page that scrolls itself the column it declares, outside any page list', async () => {
        // A page whose list owns its scrolling (External sessions) is not under an `ItemList`: declaring its column
        // is enough for its header and body to share that column's edge. A grouped scope inside it, and a surface
        // with no declared column, keep following the preference.
        const screen = await renderScreen(<>
            <PageColumnProvider value="wide">
                <ConstrainedScreenContent><></></ConstrainedScreenContent>
                <ListPresentationProvider value="grouped">
                    <ConstrainedScreenContent><></></ConstrainedScreenContent>
                </ListPresentationProvider>
            </PageColumnProvider>
            <ConstrainedScreenContent><></></ConstrainedScreenContent>
        </>);
        expect(readConstrainedMaxWidths(screen)).toEqual([
            PAGE_COLUMN_MAX_WIDTH_PX.wide, CONTENT_WIDTH_PX_BY_MODE.compact, CONTENT_WIDTH_PX_BY_MODE.compact,
        ]);
        await setContentWidthMode('full');
        expect(readConstrainedMaxWidths(screen)).toEqual([
            PAGE_COLUMN_MAX_WIDTH_PX.wide, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY,
        ]);
    });

    it('lets a page list inside a card modal take the card as its column (R-APP-7)', async () => {
        // A card modal body is a contained scope: its page list is not held to the page reading column,
        // so its sheet starts on the card's own text edge rather than 68px in from the header.
        const screen = await renderScreen(
            <ContainedPageScopeProvider>
                <ListPresentationProvider value="page">
                    <PageColumnProvider value="reading">
                        <ConstrainedScreenContent><></></ConstrainedScreenContent>
                    </PageColumnProvider>
                </ListPresentationProvider>
            </ContainedPageScopeProvider>,
        );
        expect(readConstrainedMaxWidths(screen)).toEqual([Number.POSITIVE_INFINITY]);
    });

    it('re-applies the setting to a transcript tool-calls unit row in place', async () => {
        const { ToolCallsGroupUnitRowFrame } = await import(
            '@/components/sessions/transcript/toolCalls/units/toolCallsGroupChrome'
        );

        const screen = await renderScreen(
            <ToolCallsGroupUnitRowFrame variant="cards" position="header" unitTestID="unit">
                <></>
            </ToolCallsGroupUnitRowFrame>,
        );
        expect(readConstrainedMaxWidths(screen)).toContain(CONTENT_WIDTH_PX_BY_MODE.compact);
        const mountsAfterFirstPaint = mountCounts.constrainedViews;

        await setContentWidthMode('medium');
        expect(readConstrainedMaxWidths(screen)).toContain(CONTENT_WIDTH_PX_BY_MODE.medium);
        expect(readConstrainedMaxWidths(screen)).not.toContain(CONTENT_WIDTH_PX_BY_MODE.compact);

        expect(mountCounts.constrainedViews).toBe(mountsAfterFirstPaint);
    });
});
