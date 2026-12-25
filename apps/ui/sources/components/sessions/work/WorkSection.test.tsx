import * as React from 'react';
import { act } from 'react-test-renderer';
import type { ReactTestInstance } from 'react-test-renderer';
import { StyleSheet, Text, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    HAPPIER_WORK_PANE_METRICS,
    HappierPageSheetGroup,
    HappierWorkSection,
    useHappierPageSection,
} from '@happier-dev/plugin-ui/presentation';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(standardCleanup);

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, params?: Record<string, unknown>) => (params && 'count' in params ? `${key}:${String(params.count)}` : key) });
});

const { WorkSection, WorkFlatSheet, WorkSectionEmptyLine, WorkSectionPlacementProvider } = await import('./WorkSection');
const { Item } = await import('@/components/ui/lists/Item');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { CollectionListGroupLabel } = await import('@/components/ui/lists/collection/CollectionList');

/** A row as the section's rows see it: the sheet's row inset, and whether it was asked for a hairline. */
function ProbeRow(props: Readonly<{ id: string; showDivider?: boolean }>) {
    const section = useHappierPageSection();
    return (
        <View testID={props.id}>
            <Text>{`${props.id}|inset:${String(section?.rowInsetPx)}|divider:${props.showDivider === true ? 'yes' : 'no'}`}</Text>
        </View>
    );
}

/** Whether a rendered node is (a memo of) the given shared component. */
function rendersThrough(node: ReactTestInstance, component: unknown): boolean {
    return node.type === component || node.type === (component as { type?: unknown }).type;
}

/** Item draws its row through an inner composite; it lays the row's own press target and trailing operations out side by side. */
function isItemRowComposite(node: ReactTestInstance): boolean {
    return typeof node.type === 'function' && node.type.name === 'ItemRow';
}

function separators(screen: Awaited<ReturnType<typeof renderScreen>>) {
    return screen.findAll((node) => typeof node.type === 'string' && node.props.role === 'separator');
}

describe('WorkSectionEmptyLine', () => {
    it('is the section\'s way to start when it can be pressed, and only a statement otherwise', async () => {
        const onPress = vi.fn();
        const screen = await renderScreen(
            <WorkSection testID="notes" anatomy="page" title="Notes" count="">
                <WorkSectionEmptyLine testID="notes.add" text="Add notes" onPress={onPress} />
                <WorkSectionEmptyLine testID="context.empty" text="Nothing added yet" />
            </WorkSection>,
        );
        const start = screen.findByTestId('notes.add');
        expect(start?.props.accessibilityRole).toBe('button');
        await screen.pressByTestIdAsync('notes.add');
        expect(onPress).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('context.empty')?.props.accessibilityRole).toBeUndefined();
        expect(screen.getTextContent()).toContain('Nothing added yet');
    });
});

describe('WorkSection', () => {
    it('keeps an open Setup row\'s own operations beside the row\'s press target, never inside it', async () => {
        const screen = await renderScreen(
            <WorkSectionPlacementProvider value="setup">
                <WorkSection testID="roles" anatomy="page" title="Roles" count="1 changed" action={<View testID="roles-add" />}>
                    <ProbeRow id="reviewer" />
                </WorkSection>
            </WorkSectionPlacementProvider>,
        );
        const row = () => screen.findAll((node) => node.props.testID === 'roles:row' && typeof node.props.onPress === 'function')[0]!;
        await act(async () => { row().props.onPress(); });
        const add = screen.findByTestId('roles-add')!;
        expect(add).not.toBeNull();
        // No press target encloses the operation (the row composite itself only lays it out beside its own).
        let ancestor: ReactTestInstance | null = add.parent;
        while (ancestor) {
            if (!rendersThrough(ancestor, Item) && !isItemRowComposite(ancestor)) expect(typeof ancestor.props.onPress).not.toBe('function');
            ancestor = ancestor.parent;
        }
    });

    it('rules every Setup row but the last on a page, closed ones included', async () => {
        const screen = await renderScreen(
            <ListPresentationProvider value="page"><WorkSectionPlacementProvider value="setup">
                <ItemGroup title="Setup">
                    <WorkSection testID="instructions" anatomy="page" title="Instructions" count=""><ProbeRow id="a" /></WorkSection>
                    <WorkSection testID="memory" anatomy="page" title="Memory" count=""><ProbeRow id="b" /></WorkSection>
                    <WorkSection testID="notes" anatomy="page" title="Notes" count=""><ProbeRow id="c" /></WorkSection>
                </ItemGroup>
            </WorkSectionPlacementProvider></ListPresentationProvider>,
        );
        const ruled = (id: string) => screen.findAllHostsByTestId(`${id}:row-divider`).length;
        expect([ruled('instructions'), ruled('memory'), ruled('notes')]).toEqual([1, 1, 0]);
    });

    it('draws a configuration section flat on the pane: title · quiet count · ⓘ · one action, rows on the list inset with no hairlines', async () => {
        const screen = await renderScreen(
            <WorkSection
                testID="triggers"
                anatomy="page"
                title="Triggers"
                count="5 on"
                info="Triggers run when something happens in this session."
                action={<View testID="triggers-add" />}
            >
                <HappierPageSheetGroup header={<CollectionListGroupLabel title="When a turn ends" count={2} />}>
                    <ProbeRow id="review" />
                    <ProbeRow id="notify" />
                </HappierPageSheetGroup>
                <HappierPageSheetGroup header={<CollectionListGroupLabel title="When the session starts" />}>
                    <ProbeRow id="prepare" />
                </HappierPageSheetGroup>
            </WorkSection>,
        );

        const text = screen.getTextContent();
        expect(text).toContain('Triggers');
        expect(text).toContain('5 on');
        expect(screen.findByTestId('triggers-add')).not.toBeNull();
        const info = screen.findByTestId('triggers-info');
        expect(info?.props.accessibilityLabel).toBe('Triggers run when something happens in this session.');

        // Rows sit on the Work list's own inset and draw no hairlines; one light separator divides the
        // two groups.
        for (const id of ['review', 'notify', 'prepare']) {
            expect(text).toContain(`${id}|inset:${HAPPIER_WORK_PANE_METRICS.rowInsetPx}|divider:no`);
        }
        expect(separators(screen)).toHaveLength(1);
        // The event reads before its rows.
        expect(text.indexOf('When a turn ends')).toBeLessThan(text.indexOf('review|'));
    });

    it('keeps a live-list section compact: the status title and its count, no hairline, no sheet', async () => {
        const screen = await renderScreen(
            <WorkSection testID="working" title="Working" count={6}>
                <ProbeRow id="api" />
            </WorkSection>,
        );

        expect(screen.getTextContent()).toContain('Working');
        // Core draws its Work sections through the one shared owner plugin authors use.
        expect(screen.findAll((node) => rendersThrough(node, HappierWorkSection))).toHaveLength(1);
        expect(screen.findByTestId('working-info')).toBeNull();
        const section = StyleSheet.flatten(screen.findHostByTestId('working')?.props.style) ?? {};
        expect(section.borderTopColor).toBeUndefined();
        // Not a sheet: its rows keep their own list anatomy.
        expect(screen.getTextContent()).toContain('api|inset:undefined');
    });

    it('lays its real Item rows out as page rows: a stacked control sits under the label, as on a configuration page', async () => {
        const screen = await renderScreen(
            <View>
                <WorkFlatSheet testID="top">
                    <Item testID="goal" title="Goal" accessoryLayout="stacked" rightElement={<View testID="goal-field" />} />
                </WorkFlatSheet>
                <WorkSection testID="notes" anatomy="page" title="Notes" count="">
                    <Item testID="note" title="Note" accessoryLayout="stacked" rightElement={<View testID="note-field" />} />
                </WorkSection>
            </View>,
        );
        // A page row lays a stacked control beneath its label (the row is a column); a grouped row keeps
        // it inline beside the label (the row stays a row).
        const nearestHostView = (node: ReactTestInstance) => {
            let parent = node.parent;
            while (parent && typeof parent.type !== 'string') parent = parent.parent;
            if (!parent) throw new Error('Expected a host View around the node');
            return parent;
        };
        for (const field of ['goal-field', 'note-field']) {
            const accessory = nearestHostView(screen.findHostByTestId(field)!);
            const row = nearestHostView(accessory);
            expect(StyleSheet.flatten(row.props.style)?.flexDirection).toBe('column');
        }
        // No row hairlines on either flat Work surface, even though each contains a real Item.
        expect(separators(screen)).toHaveLength(0);
    });

    it('adapts real Item controls to a narrow pane and back in both Work surfaces', async () => {
        const screen = await renderScreen(
            <View>
                <WorkFlatSheet>
                    <Item testID="role" title="Role" accessoryLayout="adaptive" rightElement={<View testID="role-select" />} />
                </WorkFlatSheet>
                <WorkSection testID="roles" anatomy="page" title="Roles" count="">
                    <Item testID="engine" title="Engine" accessoryLayout="adaptive" rightElement={<View testID="engine-select" />} />
                </WorkSection>
            </View>,
        );
        // Layout is the native boundary: use the real row's reported widths and observe
        // whether the control moves beneath its label, then returns beside it.
        for (const id of ['role', 'engine']) {
            const measured = () => screen.findHostByTestId(id)!.findAll((node) => typeof node.type === 'string'
                && typeof node.props.onLayout === 'function');
            const row = () => measured()[0]!;
            const accessory = () => measured().at(-1)!;
            const layout = async (width: number) => {
                await act(async () => row().props.onLayout({ nativeEvent: { layout: { width, height: 52, x: 0, y: 0 } } }));
                await act(async () => accessory().props.onLayout({ nativeEvent: { layout: { width: 240, height: 32, x: 0, y: 0 } } }));
            };
            await layout(820);
            expect(StyleSheet.flatten(row().props.style)?.flexDirection).not.toBe('column');
            await layout(398);
            expect(StyleSheet.flatten(row().props.style)?.flexDirection).toBe('column');
            await layout(820);
            expect(StyleSheet.flatten(row().props.style)?.flexDirection).not.toBe('column');
        }
    });
});
