import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View', Pressable: 'Pressable' });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/components/ui/layout/layout', () => ({
    useLayoutMaxWidth: () => 850,
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));

// Platform is read at render time; keep one real component graph across cases.
await import('./SegmentedChoiceItem');

afterEach(() => {
    standardCleanup();
});

const OPTIONS = [
    { id: 'hints', label: 'Light', description: 'Index file names and summaries.' },
    { id: 'deep', label: 'Deep', description: 'Index every message; uses more disk.' },
] as const;

async function renderChoice(props: Readonly<{ value: 'hints' | 'deep'; subtitle?: string; withDescriptions?: boolean }>) {
    const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
    const options = props.withDescriptions === false ? OPTIONS.map(({ id, label }) => ({ id, label })) : OPTIONS;
    return renderScreen(
        <SegmentedChoiceItem<'hints' | 'deep'>
            title="Index mode"
            subtitle={props.subtitle}
            options={options}
            value={props.value}
            onChange={() => {}}
        />,
    );
}

function texts(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
    return screen.findAllByType('Text' as never).map((node) => String(node.props.children));
}

describe('SegmentedChoiceItem', () => {
    it.each([['ios', 44], ['android', 48]] as const)('reaches the %s touch target with its hit area, never by drawing the choice taller', async (os, minimum) => {
        const { Platform, StyleSheet } = await import('react-native');
        const previous = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
        try {
            const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
            const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
            const { readHitArea } = await import('@/dev/testkit/harness/hitFrameReach');
            const { act } = await import('react-test-renderer');
            const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: os, colorScheme: 'light' }}>
                <SegmentedChoiceItem title="Index mode" options={OPTIONS} value="hints" onChange={() => {}} testIDPrefix="mode" />
            </HappierUiPlatformProvider>);
            for (const option of OPTIONS) {
                const frame = screen.findByTestId(`mode:${option.id}`)!;
                const frameStyle = StyleSheet.flatten(frame.props.style);
                const surfaceStyle = StyleSheet.flatten(frame.findAllByType('View' as never)[0]!.props.style);
                const drawn = { width: 100, height: 28 };
                await act(async () => { frame.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, ...drawn } } }); });
                const area = readHitArea(screen.findByTestId(`mode:${option.id}`)!, drawn);
                // Flush choices never reach sideways; the hit area reaches above and below only, inside the track.
                expect(frameStyle.minWidth).toBeLessThan(minimum);
                expect(surfaceStyle.minHeight).toBeUndefined();
                expect(frameStyle.paddingVertical ?? 0).toBe(0);
                expect(area.insets.left).toBe(0);
                expect(area.insets.right).toBe(0);
                expect(area.insets.top).toBeGreaterThan(0);
                expect(area.insets.top).toBeLessThan(minimum - drawn.height);
            }
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: previous });
        }
    });

    it("describes the chosen option under the label, like the dropdown row it replaces", async () => {
        const light = await renderChoice({ value: 'hints', subtitle: 'Fallback' });
        expect(texts(light)).toContain('Index file names and summaries.');
        expect(texts(light)).not.toContain('Index every message; uses more disk.');
        expect(texts(light)).not.toContain('Fallback');
        standardCleanup();

        const deep = await renderChoice({ value: 'deep' });
        expect(texts(deep)).toContain('Index every message; uses more disk.');
    });

    it('keeps its own description when the options carry none', async () => {
        const screen = await renderChoice({ value: 'deep', subtitle: 'How much Happier indexes.', withDescriptions: false });
        expect(texts(screen)).toContain('How much Happier indexes.');
    });

    // A setting's value is a radio choice, not a tab: a tablist promises panels this row never has.
    it('announces its options as a named radio group with the chosen option checked', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const screen = await renderScreen(
            <SegmentedChoiceItem<'hints' | 'deep'>
                title="Index mode" options={OPTIONS} value="deep" onChange={() => {}} testIDPrefix="mode"
            />,
        );
        const deep = screen.findByTestId('mode:deep')!;
        const hints = screen.findByTestId('mode:hints')!;
        expect(deep.props.accessibilityRole).toBe('radio');
        expect(deep.props.accessibilityState).toEqual({ checked: true, disabled: false });
        expect(deep.props['aria-checked']).toBe(true);
        expect(deep.props['aria-selected']).toBeUndefined();
        expect(hints.props.accessibilityRole).toBe('radio');
        expect(hints.props.accessibilityState).toEqual({ checked: false, disabled: false });
        expect(hints.props['aria-checked']).toBe(false);

        let group = deep.parent;
        while (group && group.props?.accessibilityRole !== 'radiogroup') group = group.parent;
        expect(group?.props.accessibilityLabel).toBe('Index mode');
        expect(screen.root.findAll((node) => node.props?.accessibilityRole === 'tablist' || node.props?.accessibilityRole === 'tab')).toHaveLength(0);
    });

    it('reads each option\'s consequence with its name, so it is heard before the option is chosen', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const screen = await renderScreen(
            <SegmentedChoiceItem title="Index mode" options={OPTIONS} value="hints" onChange={() => {}} testIDPrefix="mode" />,
        );
        const deep = OPTIONS.find((option) => option.id === 'deep')!;
        expect(screen.findByTestId('mode:deep')?.props.accessibilityLabel).toBe(`${deep.label}, ${deep.description}`);
    });

    // A choice the person must make explicitly (Preview "Runs on") starts with nothing selected.
    it('starts with no option chosen when its value is null, and the first press chooses', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const onChange = vi.fn();
        const screen = await renderScreen(
            <SegmentedChoiceItem<'hints' | 'deep'>
                title="Index mode" subtitle="Pick one to continue." options={OPTIONS} value={null}
                onChange={onChange} testIDPrefix="mode"
            />,
        );
        for (const option of OPTIONS) {
            expect(screen.findByTestId(`mode:${option.id}`)!.props.accessibilityState).toEqual({ checked: false, disabled: false });
        }
        expect(screen.findByTestId('mode:thumb')).toBeNull();
        expect(texts(screen)).toContain('Pick one to continue.');
        screen.findByTestId('mode:deep')!.props.onPress();
        expect(onChange).toHaveBeenCalledWith('deep');
    });

    it("says why one option can't be chosen: on the segment and in the row", async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const onChange = vi.fn();
        const screen = await renderScreen(
            <SegmentedChoiceItem<'none' | 'tmux'>
                title="Terminal host"
                options={[
                    { id: 'none', label: 'None' },
                    { id: 'tmux', label: 'tmux', unavailableReason: 'tmux is not detected on this machine.' },
                ]}
                value="none"
                onChange={onChange}
                testIDPrefix="host"
            />,
        );
        const tmux = screen.findByTestId('host:tmux')!;
        expect(tmux.props.accessibilityState).toEqual({ checked: false, disabled: true });
        expect(tmux.props.accessibilityLabel).toBe('tmux, tmux is not detected on this machine.');
        expect(screen.findByTestId('host:none')!.props.accessibilityLabel).toBe('None');
        expect(texts(screen).join(' ')).toContain('tmux is not detected on this machine.');

        screen.pressByTestId('host:tmux');
        expect(onChange).not.toHaveBeenCalled();
    });

    it('keeps the row explanation and option reason visible while the whole row is disabled', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const screen = await renderScreen(
            <SegmentedChoiceItem<'recent' | 'resume'>
                title="Restore memory by"
                subtitle="Turn on “Remember” to choose."
                disabled
                options={[
                    { id: 'recent', label: 'Recent messages' },
                    { id: 'resume', label: 'Resuming the agent', unavailableReason: 'Needs the Voice agent.' },
                ]}
                value="recent"
                onChange={() => {}}
                testIDPrefix="restore"
            />,
        );
        const { Item } = await import('./Item');
        expect(screen.findAllByType(Item)[0]?.props.subtitle).toBe('Turn on “Remember” to choose.\nNeeds the Voice agent.');
        expect(screen.findByTestId('restore:resume')!.props.accessibilityLabel).toBe('Resuming the agent, Needs the Voice agent.');
    });

    it('shows icon-only segments named by their labels when every option has an icon', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const screen = await renderScreen(
            <SegmentedChoiceItem<'light' | 'dark'>
                title="Theme"
                options={[
                    { id: 'light', label: 'Light', icon: React.createElement('Glyph', { name: 'sun' }) },
                    { id: 'dark', label: 'Dark', icon: React.createElement('Glyph', { name: 'moon' }) },
                ]}
                value="light"
                onChange={() => {}}
                testIDPrefix="theme"
            />,
        );
        expect(screen.findAllByType('Glyph' as never).map((node) => node.props.name)).toEqual(['sun', 'moon']);
        expect(texts(screen)).not.toContain('Light');
        expect(screen.findByTestId('theme:dark')?.props.accessibilityLabel).toBe('Dark');
    });

    it('keeps a menu row\'s segmented choice beside its label in a narrow menu, while a narrow page row stacks it', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 44 } } });
        const placement = async (rowRole: 'menu' | 'item') => {
            const screen = await renderScreen(<SegmentedChoiceItem title="Width" options={OPTIONS} value="hints" onChange={() => {}} rowRole={rowRole} />);
            const { act } = await import('react-test-renderer');
            const { StyleSheet } = await import('react-native');
            // The row is a narrow 260 pt menu or phone row; the segmented control's natural width is 100 pt.
            await act(async () => {
                for (const node of screen.root.findAll(candidate => typeof candidate.props.onLayout === 'function')) {
                    node.props.onLayout(layout(StyleSheet.flatten(node.props.style)?.flexShrink === 0 ? 100 : 260));
                }
            });
            // The inline accessory keeps its natural width (flexShrink 0); a stacked one spans the row.
            return screen.root.findAll(candidate => typeof candidate.props.onLayout === 'function'
                && StyleSheet.flatten(candidate.props.style)?.flexShrink === 0).length > 0 ? 'inline' : 'stacked';
        };
        expect(await placement('menu')).toBe('inline');
        expect(await placement('item')).toBe('stacked');
    });
    it('keeps its label on one line beside six choices, which take the room that is left', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const { act } = await import('react-test-renderer');
        const { StyleSheet } = await import('react-native');
        const screen = await renderScreen(<SegmentedChoiceItem title="Wiederholt sich" options={OPTIONS} value="hints" onChange={() => {}} besideWidth={436} />);
        // The label's own width, measured on one line out of sight: 97 px.
        const measures = screen.root.findAll(node => String(node.type) === 'Text' && node.props.children === 'Wiederholt sich'
            && typeof node.props.onLayout === 'function');
        expect(measures.length).toBeGreaterThan(0);
        await act(async () => {
            for (const node of measures) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 97, height: 20 } } });
        });
        const shown = screen.root.findAll(node => String(node.type) === 'Text' && node.props.children === 'Wiederholt sich'
            && StyleSheet.flatten(node.props.style)?.position !== 'absolute')[0]!;
        const floors: number[] = [];
        for (let at = shown.parent; at; at = at.parent) {
            const minWidth = typeof at.type === 'string' ? StyleSheet.flatten(at.props.style)?.minWidth : undefined;
            if (typeof minWidth === 'number' && minWidth > 0) floors.push(minWidth);
        }
        expect(Math.max(0, ...floors)).toBeGreaterThanOrEqual(97);
    });
    // R4-2: under the deploy ask a saved draft's Setup is read-only. A flow choice there shows its value at full ink,
    // announces read-only rather than disabled, and takes no press, as a bar or folded into its select.
    it('reads as a value, not a disabled control, in a read-only flow field: no dim, no press, no select', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const { act } = await import('react-test-renderer');
        const { StyleSheet } = await import('react-native');
        const onChange = vi.fn();
        const strategies = [
            { id: 'order', label: 'In order' },
            { id: 'balance', label: 'Balance' },
            { id: 'least', label: 'Least used' },
            { id: 'most', label: 'Most left' },
        ] as const;
        const screen = await renderScreen(<SegmentedChoiceItem<(typeof strategies)[number]['id']>
            title="Strategy" options={strategies} value="balance" onChange={onChange} testIDPrefix="strategy"
            presentation="flow" testID="strategy-field" readOnly
        />);
        const fieldOpacity = () => StyleSheet.flatten(screen.findByTestId('strategy-field')!.props.style)?.opacity;
        expect(fieldOpacity()).toBe(1);
        const group = screen.root.findAll(node => typeof node.type === 'string' && node.props.accessibilityRole === 'radiogroup')[0]!;
        expect(group.props['aria-readonly']).toBe(true);
        for (const option of strategies) {
            const segment = screen.findByTestId(`strategy:${option.id}`)!;
            expect(segment.props.accessibilityState?.disabled).toBe(false);
            expect(segment.props.tabIndex ?? -1).toBe(-1);
        }
        screen.findByTestId('strategy:least')!.props.onPress?.();
        expect(onChange).not.toHaveBeenCalled();

        // Folded into its select on a narrow phone row, the trigger still shows the value and does not open.
        const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 32 } } });
        const layOutRow = () => act(async () => {
            for (const node of screen.root.findAll(candidate => typeof candidate.type === 'string' && typeof candidate.props.onLayout === 'function')) {
                const captions = node.findAll(child => String(child.type) === 'Text');
                node.props.onLayout(layout(captions.length === 1 ? 110 : 300));
            }
        });
        await layOutRow();
        await layOutRow();
        const trigger = screen.findByTestId('strategy:select')!;
        expect(trigger.props.accessibilityLabel).toBe('Strategy, Balance');
        expect(trigger.props['aria-readonly']).toBe(true);
        expect(trigger.props.accessibilityState?.disabled).toBe(false);
        expect(trigger.props.onPress).toBeUndefined();
        expect(fieldOpacity()).toBe(1);
    });

    it('turns into a field select of the same options when its stacked row is too narrow for every option', async () => {
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const { act } = await import('react-test-renderer');
        const onChange = vi.fn();
        const strategies = [
            { id: 'order', label: 'In order' },
            { id: 'balance', label: 'Balance' },
            { id: 'least', label: 'Least used' },
            { id: 'most', label: 'Most left' },
        ] as const;
        const screen = await renderScreen(<SegmentedChoiceItem<(typeof strategies)[number]['id']>
            title="Strategy" options={strategies} value="balance" onChange={onChange} testIDPrefix="strategy"
        />);
        const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 32 } } });
        // A 300 pt phone row: every box spans it, except a box holding one caption, which is 110 pt wide.
        const layOutRow = () => act(async () => {
            for (const node of screen.root.findAll(candidate => typeof candidate.type === 'string' && typeof candidate.props.onLayout === 'function')) {
                const captions = node.findAll(child => String(child.type) === 'Text');
                node.props.onLayout(layout(captions.length === 1 ? 110 : 300));
            }
        });
        await layOutRow();
        await layOutRow();
        for (const option of strategies) expect(screen.findByTestId(`strategy:${option.id}`)).toBeNull();
        expect(screen.findByTestId('strategy:select')?.props.accessibilityLabel).toBe('Strategy, Balance');
    });
});


describe('localized stacked choices', () => {
    it('refreshes the overflow label with the active locale', async () => {
        const { act } = await import('react-test-renderer');
        const { SegmentedChoiceItem } = await import('./SegmentedChoiceItem');
        const { t, getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } = await import('@/text');
        const original = getPreferredLanguage();
        await preloadTranslations('fr');
        setPreferredLanguageFromSettings('en');
        try {
            const screen = await renderScreen(
                <SegmentedChoiceItem title="Choice" options={OPTIONS} value="hints" onChange={() => {}} />,
            );
            const layOutRow = () => act(async () => {
                for (const node of screen.root.findAll(candidate => typeof candidate.type === 'string' && typeof candidate.props.onLayout === 'function')) {
                    const captions = node.findAll(child => String(child.type) === 'Text');
                    node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: captions.length === 1 ? 110 : 300, height: 32 } } });
                }
            });
            await layOutRow();
            await layOutRow();
            expect(screen.findAll(node => node.props.overflow?.label === t('common.more')).length).toBeGreaterThan(0);
            await act(async () => { setPreferredLanguageFromSettings('fr'); });
            expect(screen.findAll(node => node.props.overflow?.label === t('common.more')).length).toBeGreaterThan(0);
        } finally { await act(async () => { setPreferredLanguageFromSettings(original); }); }
    });
});
