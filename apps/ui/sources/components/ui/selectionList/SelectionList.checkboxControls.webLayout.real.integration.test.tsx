// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const view = vi.hoisted(() => ({ width: 1440, height: 900 }));
// The window is a platform boundary: the same list first on a desktop page, then on a phone.
vi.mock('react-native', async () => ({
    ...await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
    useWindowDimensions: () => ({ ...view, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ ...view, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove() {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native');
    const mock = createReanimatedModuleMock();
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

installWebLayoutBridge();
const { ACTION_FAMILIES, ActionPickerConsumer, EMPTY_DRAFT, familyTitle, isGrantable } = await import('./__tests__/actionPickerConsumer.testSupport');
const { SelectionListSectionHeader } = await import('./SelectionListSectionHeader');
const { SelectionListSelectedMarkContext } = await import('./SelectionListOptionPresentationContext');

it('keeps the choice beside a wide row and puts it under the words at their full width on a phone, with the draft kept', async () => {
    const family = ACTION_FAMILIES.find((candidate) => candidate.entries.slice(0, 4).filter(isGrantable).length > 1)!;
    const entry = family.entries.slice(0, 4).find(isGrantable)!;
    const id = entry.actionId as string;
    const subgroup = `More in ${familyTitle(family)}`;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let setNarrow!: (narrow: boolean) => void;
    let selected: ReadonlySet<string> = new Set();
    function Page() {
        const [draft, setDraft] = React.useState({ ...EMPTY_DRAFT, selectedIds: new Set([id]) as ReadonlySet<string> });
        const [narrow, set] = React.useState(false);
        setNarrow = set;
        selected = draft.selectedIds;
        return (
            <View style={{ width: narrow ? 390 : 944 }}>
                <ActionPickerConsumer draft={draft} onDraft={setDraft} narrow={narrow} entriesPerFamily={4} subgroupAfter={2} />
            </View>
        );
    }
    const measure = () => measureWebLayout(host, {
        viewport: view,
        texts: [entry.title, familyTitle(family), subgroup],
        settle: async (replay) => { await act(replay); },
    });
    try {
        await act(async () => root.render(<Page />));
        const wide = await measure();
        const control = `control:${id}:mode`;
        const row = `picker:root:option-wrapper:${id}`;
        const inside = (layout: typeof wide, testId: string) => {
            const at = layout.rect(testId);
            const frame = layout.rect(row);
            expect(at.left).toBeGreaterThanOrEqual(frame.left);
            expect(at.right).toBeLessThanOrEqual(frame.right);
            expect(at.receivesPointer).not.toBe(false);
            return at;
        };
        const middle = (rect: { top: number; bottom: number }) => (rect.top + rect.bottom) / 2;
        expect(inside(wide, control).left).toBeGreaterThan(wide.textRects(entry.title)[0]!.left);
        expect(Math.abs(middle(inside(wide, control)) - middle(inside(wide, `details:${id}`)))).toBeLessThanOrEqual(1);
        // A heading's words stand on the rows' own text column, with a box before them or (a subgroup) without one.
        for (const heading of [familyTitle(family), subgroup]) {
            expect(Math.abs(wide.textRects(heading)[0]!.left - wide.textRects(entry.title)[0]!.left)).toBeLessThanOrEqual(1);
        }

        view.width = 390;
        view.height = 844;
        await act(async () => setNarrow(true));
        const phone = await measure();
        const title = phone.textRects(entry.title)[0]!;
        const stacked = inside(phone, control);
        expect(Math.abs(phone.textRects(subgroup)[0]!.left - title.left)).toBeLessThanOrEqual(1);
        expect(stacked.top).toBeGreaterThanOrEqual(phone.rect(`picker:root:option:${id}`).bottom - 1);
        expect(Math.abs(stacked.left - title.left)).toBeLessThanOrEqual(1);
        expect(phone.rect(`result:${id}`).top).toBeGreaterThanOrEqual(stacked.bottom);
        // The caret keeps the words' line and takes its press; it never drops beneath with the control.
        expect(inside(phone, `details:${id}`).top).toBeLessThan(stacked.top);
        expect([...selected]).toEqual([id]);
    } finally {
        act(() => root.unmount());
        host.remove();
    }
}, 120_000);

// A popover on a phone app takes its height from the hidden copy: a shorter heading there would cut the last row.
it('measures a heading with a box at the height it is drawn', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const heading = (measureMode: boolean) => (
        <View testID={measureMode ? 'measured' : 'drawn'} style={{ width: 390 }}>
            <SelectionListSectionHeader title="Sessions" description="4 of 213" measureMode={measureMode}
                action={{ label: 'Select all', onPress: () => {}, selectionState: 'some' }} />
        </View>
    );
    try {
        await act(async () => root.render(
            <SelectionListSelectedMarkContext.Provider value="checkbox">{heading(false)}{heading(true)}</SelectionListSelectedMarkContext.Provider>,
        ));
        const layout = await measureWebLayout(host, { viewport: view, settle: async (replay) => { await act(replay); } });
        const height = (testId: string) => layout.rect(testId).bottom - layout.rect(testId).top;
        expect(height('drawn')).toBeGreaterThan(0);
        expect(height('measured')).toBe(height('drawn'));
    } finally {
        act(() => root.unmount());
        host.remove();
    }
}, 120_000);
