import React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { Dimensions } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from './uiListsTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installUiListsCommonModuleMocks();

vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));

const { Item } = await import('./Item');
const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
const { ListPresentationProvider } = await import('./listPresentation');
const { HappierFieldBoxTrigger } = await import('@happier-dev/plugin-ui/presentation');
const { View } = await import('react-native');

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

const PHONE = 390;
const DESKTOP = 1440;
const FIELD = { borderColor: 'gray', backgroundColor: 'white', edge: null, focusRing: null } as const;

function ancestors(node: ReactTestInstance): ReactTestInstance[] {
    const found: ReactTestInstance[] = [];
    for (let parent = node.parent; parent; parent = parent.parent) if (typeof parent.type === 'string') found.push(parent);
    return found;
}

/** A settings row in a window of one width and a column of another, with the row's width reported as a browser would. */
async function renderRow(row: React.ReactElement, windowWidth: number, rowWidth: number, controlId: string) {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: windowWidth, height: 844, scale: 1, fontScale: 1 });
    const screen = await renderScreen(<ListPresentationProvider value="page">{row}</ListPresentationProvider>);
    const control = () => screen.findHostByTestId(controlId)!;
    const report = (node: ReactTestInstance, width: number) =>
        act(async () => { node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 32 } } }); });
    await report(ancestors(control()).filter((node) => typeof node.props.onLayout === 'function').at(-1)!, rowWidth);
    return { screen, control, report };
}

async function renderSelect(windowWidth: number, rowWidth: number, span: 'content' | 'intrinsic') {
    const { control } = await renderRow(<Item title="Agent and model" accessoryLayout="adaptive" showChevron={false}
        rightElement={<HappierFieldBoxTrigger colors={FIELD} span={span}><View testID="value" /></HappierFieldBoxTrigger>} />,
    windowWidth, rowWidth, 'value');
    return flattenTestStyle(ancestors(control())[0]!.props.style);
}

/** Lays out a three-way choice whose widest option measures `widest` with its roomy padding, and reads one segment. */
async function renderChoice(windowWidth: number, rowWidth: number, widest: number) {
    const options = ['Never', 'After asking', 'Yes'].map((label) => ({ id: label, label }));
    const { screen, control, report } = await renderRow(<SegmentedChoiceItem title="Can change files" options={options}
        value="Never" onChange={() => {}} testIDPrefix="choice" />, windowWidth, rowWidth, 'choice:Never');
    const hidden = (node: ReactTestInstance) => [node, ...ancestors(node)].some((entry) => entry.props['aria-hidden'] === true);
    const measured = screen.root.findAll((node) => typeof node.type === 'string' && typeof node.props.onLayout === 'function' && hidden(node));
    for (const node of measured) {
        const text = node.findAll((child) => String(child.type) === 'Text').flatMap((child) => child.children.filter((entry) => typeof entry === 'string')).join('');
        await report(node, text === 'After asking' ? widest : 70);
    }
    if (measured.length > 0) {
        const bar = ancestors(measured[0]!).find((node) => typeof node.props.onLayout === 'function')!;
        await report(bar, rowWidth - 32);
    }
    const segment = control();
    return {
        select: screen.findHostByTestId('choice:select') !== null,
        ...(segment ? { basis: flattenTestStyle(segment.props.style).flexBasis, grow: flattenTestStyle(segment.props.style).flexGrow } : {}),
    };
}

describe('a setting under its label on a phone', () => {
    it.each(['content', 'intrinsic'] as const)('gives a %s select the row\'s whole width, and only there', async (span) => {
        const phone = await renderSelect(PHONE, 358, span);
        expect(phone).toMatchObject({ alignSelf: 'stretch' });
        expect(phone.maxWidth).toBeUndefined();
        // Beside its label on a desktop, and beneath it in a narrow desktop pane, the select keeps its own width.
        for (const rowWidth of [900, 358]) {
            const desktop = await renderSelect(DESKTOP, rowWidth, span);
            expect(desktop.alignSelf).toBeUndefined();
            expect(desktop.maxWidth).toBeGreaterThan(0);
        }
    });

    it('fills the row with equal segments while the longest option fits its part', async () => {
        expect(await renderChoice(PHONE, 358, 110)).toEqual({ select: false, basis: 0, grow: 1 });
        // The tight padding decides, so a longer translation still gets an equal part.
        expect(await renderChoice(PHONE, 358, 122)).toEqual({ select: false, basis: 0, grow: 1 });
    });

    it('keeps segments as wide as their words when an equal part would cut the longest one, and the select past the row', async () => {
        expect(await renderChoice(PHONE, 358, 160)).toEqual({ select: false, basis: 'auto', grow: 0 });
        expect((await renderChoice(PHONE, 358, 240)).select).toBe(true);
    });

    it('leaves segments as wide as their words on a desktop, in a narrow pane too', async () => {
        expect(await renderChoice(DESKTOP, 900, 110)).toEqual({ select: false, basis: 'auto', grow: 0 });
        expect(await renderChoice(DESKTOP, 358, 110)).toEqual({ select: false, basis: 'auto', grow: 0 });
    });

    it('leaves a switch and a button as they are', async () => {
        const { Switch } = await import('@/components/ui/forms/Switch.web');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const styles = async (windowWidth: number, control: React.ReactElement) => {
            const rendered = await renderRow(<Item title="Snap" accessoryLayout="adaptive" showChevron={false}
                rightElement={<View testID="control">{control}</View>} />, windowWidth, 358, 'control');
            const slot = rendered.control();
            const drawn = slot.findAll((node) => typeof node.type === 'string');
            expect(drawn.length).toBeGreaterThan(1);
            return [...drawn, ...ancestors(slot)].map((node) => flattenTestStyle(node.props.style ?? {}));
        };
        const toggle = <Switch value onValueChange={() => {}} />;
        const button = <RoundButton title="Review" onPress={() => {}} />;
        expect(await styles(PHONE, toggle)).toEqual(await styles(DESKTOP, toggle));
        expect(await styles(PHONE, button)).toEqual(await styles(DESKTOP, button));
    });
});
