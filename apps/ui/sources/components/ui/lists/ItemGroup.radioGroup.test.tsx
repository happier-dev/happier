import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from './uiListsTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installUiListsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Pressable: React.forwardRef((props: any, ref: React.ForwardedRef<unknown>) => (
                React.createElement('Pressable', { ...props, ref }, props.children)
            )),
        });
    },
});

type ProviderId = 'off' | 'hosted' | 'openai' | 'codex' | 'none';

let ItemGroupComponent: typeof import('./ItemGroup')['ItemGroup'];
let ItemComponent: typeof import('./Item')['Item'];

beforeAll(async () => {
    ({ ItemGroup: ItemGroupComponent } = await import('./ItemGroup'));
    ({ Item: ItemComponent } = await import('./Item'));
});

const PROVIDERS = [
    { id: 'off', label: 'Off', disabled: false },
    { id: 'hosted', label: 'Hosted voice', disabled: true },
    { id: 'openai', label: 'OpenAI', disabled: false },
    { id: 'codex', label: 'Codex', disabled: false },
] as const;

function RadioGroupHarness(props: Readonly<{
    initialSelected: ProviderId;
    onSelect?: (id: Exclude<ProviderId, 'none'>) => void;
}>) {
    const [selected, setSelected] = React.useState<ProviderId>(props.initialSelected);
    return (
        <ItemGroupComponent accessibilityRole="radiogroup" accessibilityLabel="Voice provider">
            {PROVIDERS.map((provider) => (
                <ItemComponent
                    key={provider.id}
                    testID={`provider:${provider.id}`}
                    title={provider.label}
                    accessibilityRole="radio"
                    webRole="radio"
                    selected={selected === provider.id}
                    disabled={provider.disabled}
                    onPress={provider.disabled ? undefined : () => {
                        setSelected(provider.id);
                        props.onSelect?.(provider.id);
                    }}
                    showChevron={false}
                />
            ))}
        </ItemGroupComponent>
    );
}

function keyEvent(key: string) {
    return {
        key,
        nativeEvent: { key },
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
    };
}

describe('ItemGroup radio selection', () => {
    it('tabs into Choose by hand when checked and selects a preset once with an arrow', async () => {
        const { ManagedStartFromSection } = await import('@/components/settings/machines/managed/ManagedStartFromSection');
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { opened } = createPlainManagedMachinePresetFixture({
            id: 'saved', homeId: 'home', revision: 1, name: 'Saved preset',
            owner: { kind: 'account', accountId: 'owner' },
            launch: { provider: { pluginId: 'fixture.compute', localId: 'server' }, schemaVersion: 1, name: 'Saved preset', choices: {} },
        });
        const onChange = vi.fn();
        const focusPreset = vi.fn();
        function Harness() {
            const [selectedId, setSelectedId] = React.useState<string | null>(null);
            return <ManagedStartFromSection presets={[opened]} selectedId={selectedId} disabled={false}
                onChange={id => { onChange(id); setSelectedId(id); }} testID="start-from" />;
        }
        const screen = await renderScreen(<Harness />, {
            createNodeMock: (element) => element.props.testID === 'start-from:saved' ? { focus: focusPreset } : {},
        });
        const hand = screen.findByTestId('start-from:hand')!;
        expect(hand.props['aria-checked']).toBe(true);
        expect(hand.props.tabIndex).toBe(0);
        await screen.pressByTestIdAsync('start-from:hand');
        expect(onChange).not.toHaveBeenCalled();
        await act(async () => hand.props.onKeyDown(keyEvent('ArrowDown')));
        expect(onChange.mock.calls).toEqual([['saved']]);
        expect(focusPreset).toHaveBeenCalledOnce();
        expect(screen.findByTestId('start-from:saved')!.props['aria-checked']).toBe(true);
        expect(screen.findByTestId('start-from:saved')!.props.tabIndex).toBe(0);
    });
    it.each([undefined, 'Explicit name'])('names a titled radio group with its title unless explicitly labeled (%s)', async (accessibilityLabel) => {
        const screen = await renderScreen(
            <ItemGroupComponent title="Use" accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel}>
                <ItemComponent title="A fresh clone" accessibilityRole="radio" onPress={() => {}} />
            </ItemGroupComponent>,
        );
        const group = screen.findAllByType('View' as never).find((node) => node.props.role === 'radiogroup');
        expect(group?.props.accessibilityLabel).toBe(accessibilityLabel ?? 'Use');
        expect(group?.props['aria-label']).toBe(accessibilityLabel ?? 'Use');
    });

    // Cut 58 axe (Machine details, "Included with Happier"): a section's name sat on a role-less box, which a reader
    // drops (`aria-prohibited-attr`). A named section is a named group, as a plugin page section is.
    it.each(['sheet', 'none'] as const)('names a titled section as a group, never a label on a role-less box (surface %s)', async (surface) => {
        const screen = await renderScreen(
            <ItemGroupComponent title="Included with Happier" surface={surface}>
                <ItemComponent title="Browser" onPress={() => {}} />
            </ItemGroupComponent>,
        );
        const named = screen.findAllByProps({ 'aria-label': 'Included with Happier' });
        expect(named.length).toBeGreaterThan(0);
        expect(named.map((node) => node.props.role)).toEqual(named.map(() => 'group'));
    });

    it('exposes one named radio group with checked, disabled, and roving-tab-stop semantics', async () => {
        const screen = await renderScreen(
            <RadioGroupHarness initialSelected="openai" />,
        );

        const group = screen.findAllByType('View' as never).find((node) => node.props.role === 'radiogroup');
        expect(group?.props.accessibilityLabel).toBe('Voice provider');
        expect(group?.props['aria-label']).toBe('Voice provider');

        const rows = PROVIDERS.map((provider) => screen.findByTestId(`provider:${provider.id}`)!);
        expect(rows.map((row) => row.props.role)).toEqual(['radio', 'radio', 'radio', 'radio']);
        expect(rows.map((row) => row.props['aria-checked'])).toEqual([false, false, true, false]);
        expect(rows.map((row) => row.props.tabIndex)).toEqual([-1, -1, 0, -1]);
        expect(rows[1]?.props.accessibilityState).toEqual({ checked: false, disabled: true });
        expect(rows[1]?.props['aria-disabled']).toBe(true);
    });

    it('preserves native screen-reader group, radio, checked, and disabled semantics', async () => {
        const { Platform } = await import('react-native');
        const previousPlatform = Platform.OS;
        (Platform as { OS: string }).OS = 'ios';
        try {
            const screen = await renderScreen(
                <RadioGroupHarness initialSelected="openai" />,
            );
            const group = screen.findAllByType('View' as never)
                .find((node) => node.props.accessibilityRole === 'radiogroup');
            expect(group?.props.accessibilityLabel).toBe('Voice provider');
            expect(group?.props.role).toBeUndefined();
            expect(screen.findByTestId('provider:openai')?.props.accessibilityRole).toBe('radio');
            expect(screen.findByTestId('provider:openai')?.props.accessibilityState).toEqual({ checked: true });
            expect(screen.findByTestId('provider:hosted')?.props.accessibilityState).toEqual({
                checked: false,
                disabled: true,
            });
        } finally {
            (Platform as { OS: string }).OS = previousPlatform;
        }
    });

    it('exposes a named native radio group for a bare Home picker', async () => {
        const { Platform } = await import('react-native');
        const previousPlatform = Platform.OS;
        (Platform as { OS: string }).OS = 'ios';
        try {
            const screen = await renderScreen(
                <ItemGroupComponent surface="none" accessibilityRole="radiogroup" accessibilityLabel="Choose a Home">
                    <ItemComponent title="Home A" testID="home-a" accessibilityRole="radio" selected onPress={() => {}} />
                    <ItemComponent title="Home B" testID="home-b" accessibilityRole="radio" onPress={() => {}} />
                </ItemGroupComponent>,
            );
            const group = screen.findAllByType('View' as never)
                .find(node => node.props.accessibilityRole === 'radiogroup');
            expect(group?.props.accessibilityLabel).toBe('Choose a Home');
            expect(screen.findByTestId('home-a')?.props.accessibilityState.checked).toBe(true);
            expect(screen.findByTestId('home-b')?.props.accessibilityState.checked).toBe(false);
        } finally {
            (Platform as { OS: string }).OS = previousPlatform;
        }
    });

    it('uses a string title as the native radio-group name', async () => {
        const { Platform } = await import('react-native');
        const previousPlatform = Platform.OS;
        (Platform as { OS: string }).OS = 'ios';
        try {
            const screen = await renderScreen(
                <ItemGroupComponent title="Use" accessibilityRole="radiogroup">
                    <ItemComponent title="A fresh clone" accessibilityRole="radio" onPress={() => {}} />
                </ItemGroupComponent>,
            );
            const group = screen.findAllByType('View' as never)
                .find((node) => node.props.accessibilityRole === 'radiogroup');
            expect(group?.props.accessibilityLabel).toBe('Use');
        } finally {
            (Platform as { OS: string }).OS = previousPlatform;
        }
    });

    it.each([undefined, '   '])('requires a non-empty accessible name for an untitled radiogroup (%s)', async (accessibilityLabel) => {
        await expect(renderScreen(
            <ItemGroupComponent accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel}>
                <ItemComponent
                    testID="unnamed-radio"
                    title="Unlabeled group option"
                    accessibilityRole="radio"
                    webRole="radio"
                    onPress={() => {}}
                />
            </ItemGroupComponent>,
        )).rejects.toThrow(/accessible name/i);
    });

    it('projects an omitted radio selection as Boolean unchecked state', async () => {
        const screen = await renderScreen(
            <ItemGroupComponent accessibilityRole="radiogroup" accessibilityLabel="Unselected provider">
                <ItemComponent
                    testID="unselected-radio"
                    title="Unselected"
                    accessibilityRole="radio"
                    webRole="radio"
                    onPress={() => {}}
                />
            </ItemGroupComponent>,
        );

        const row = screen.findByTestId('unselected-radio')!;
        expect(row.props.accessibilityState).toEqual({ checked: false });
        expect(row.props['aria-checked']).toBe(false);
    });

    it('selects and focuses enabled neighbors with every Arrow key plus Home and End', async () => {
        const onSelect = vi.fn();
        const focusByTestId = new Map<string, ReturnType<typeof vi.fn>>();
        const screen = await renderScreen(
            <RadioGroupHarness initialSelected="openai" onSelect={onSelect} />,
            {
                createNodeMock: (element) => {
                    const testID = (element.props as { testID?: string }).testID;
                    if (typeof testID !== 'string' || !testID.startsWith('provider:')) return {};
                    const focus = vi.fn();
                    focusByTestId.set(testID, focus);
                    return { focus };
                },
            },
        );

        const pressKey = async (testID: string, key: string) => {
            const event = keyEvent(key);
            await act(async () => {
                screen.findByTestId(testID)?.props.onKeyDown?.(event);
            });
            expect(event.preventDefault).toHaveBeenCalledOnce();
            expect(event.stopPropagation).toHaveBeenCalledOnce();
        };

        await pressKey('provider:openai', 'ArrowRight');
        expect(onSelect).toHaveBeenLastCalledWith('codex');
        expect(focusByTestId.get('provider:codex')).toHaveBeenCalledOnce();
        expect(screen.findByTestId('provider:codex')?.props.tabIndex).toBe(0);

        await pressKey('provider:codex', 'ArrowDown');
        expect(onSelect).toHaveBeenLastCalledWith('off');
        expect(focusByTestId.get('provider:off')).toHaveBeenCalledOnce();

        await pressKey('provider:off', 'ArrowLeft');
        expect(onSelect).toHaveBeenLastCalledWith('codex');

        await pressKey('provider:codex', 'ArrowUp');
        expect(onSelect).toHaveBeenLastCalledWith('openai');

        await pressKey('provider:openai', 'Home');
        expect(onSelect).toHaveBeenLastCalledWith('off');

        await pressKey('provider:off', 'End');
        expect(onSelect).toHaveBeenLastCalledWith('codex');

        expect(onSelect.mock.calls.map(([id]) => id)).toEqual([
            'codex',
            'off',
            'codex',
            'openai',
            'off',
            'codex',
        ]);
        expect(onSelect).not.toHaveBeenCalledWith('hosted');
    });

    it('follows visual Left and Right order in RTL layouts while skipping disabled rows', async () => {
        const { I18nManager } = await import('react-native');
        const previousIsRTL = I18nManager.isRTL;
        (I18nManager as { isRTL: boolean }).isRTL = true;
        try {
            const onSelect = vi.fn();
            const screen = await renderScreen(
                <RadioGroupHarness initialSelected="openai" onSelect={onSelect} />,
            );

            await act(async () => {
                screen.findByTestId('provider:openai')?.props.onKeyDown?.(keyEvent('ArrowRight'));
            });
            await act(async () => {
                screen.findByTestId('provider:off')?.props.onKeyDown?.(keyEvent('ArrowLeft'));
            });

            expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['off', 'openai']);
            expect(onSelect).not.toHaveBeenCalledWith('hosted');
        } finally {
            (I18nManager as { isRTL: boolean }).isRTL = previousIsRTL;
        }
    });

    it('uses the first enabled row as the sole tab stop when selection is absent or disabled', async () => {
        const noSelection = await renderScreen(<RadioGroupHarness initialSelected="none" />);
        const disabledSelection = await renderScreen(<RadioGroupHarness initialSelected="hosted" />);

        for (const screen of [noSelection, disabledSelection]) {
            expect(PROVIDERS.map((provider) => (
                screen.findByTestId(`provider:${provider.id}`)?.props.tabIndex
            ))).toEqual([0, -1, -1, -1]);
        }
    });

    it('skips loading radios and leaves an all-disabled group without a tab stop', async () => {
        const onSelect = vi.fn();
        const screen = await renderScreen(
            <ItemGroupComponent accessibilityRole="radiogroup" accessibilityLabel="Loading providers">
                <ItemComponent
                    testID="loading:first"
                    title="First"
                    accessibilityRole="radio"
                    webRole="radio"
                    selected={true}
                    onPress={() => onSelect('first')}
                />
                <ItemComponent
                    testID="loading:pending"
                    title="Pending"
                    accessibilityRole="radio"
                    webRole="radio"
                    loading={true}
                    onPress={() => onSelect('pending')}
                />
                <ItemComponent
                    testID="loading:last"
                    title="Last"
                    accessibilityRole="radio"
                    webRole="radio"
                    onPress={() => onSelect('last')}
                />
            </ItemGroupComponent>,
        );

        await act(async () => {
            screen.findByTestId('loading:first')?.props.onKeyDown?.(keyEvent('ArrowRight'));
        });
        expect(onSelect).toHaveBeenCalledExactlyOnceWith('last');

        const allDisabled = await renderScreen(
            <ItemGroupComponent accessibilityRole="radiogroup" accessibilityLabel="Unavailable providers">
                <ItemComponent
                    testID="disabled:first"
                    title="Disabled first"
                    accessibilityRole="radio"
                    webRole="radio"
                    disabled={true}
                    onPress={() => {}}
                />
                <ItemComponent
                    testID="disabled:second"
                    title="Disabled second"
                    accessibilityRole="radio"
                    webRole="radio"
                    loading={true}
                    onPress={() => {}}
                />
            </ItemGroupComponent>,
        );
        expect(['disabled:first', 'disabled:second'].map((testID) => (
            allDisabled.findByTestId(testID)?.props.tabIndex
        ))).toEqual([-1, -1]);
    });

    it('activates Space once and leaves Enter to the Pressable without moving to a neighbor', async () => {
        const onSelect = vi.fn();
        const screen = await renderScreen(
            <RadioGroupHarness initialSelected="openai" onSelect={onSelect} />,
        );
        const codex = screen.findByTestId('provider:codex')!;

        await act(async () => {
            codex.props.onKeyDown(keyEvent(' '));
        });
        expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['codex']);
        expect(screen.findByTestId('provider:codex')?.props.tabIndex).toBe(0);
        expect(screen.findByTestId('provider:off')?.props.tabIndex).toBe(-1);

        await act(async () => {
            screen.findByTestId('provider:off')?.props.onKeyDown(keyEvent('Enter'));
        });
        expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['codex']);

        await screen.pressByTestIdAsync('provider:off');
        expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['codex', 'off']);
        expect(onSelect).not.toHaveBeenCalledWith('openai');
        expect(onSelect).not.toHaveBeenCalledWith('hosted');

        const unrelatedKey = keyEvent('PageDown');
        await act(async () => {
            screen.findByTestId('provider:off')?.props.onKeyDown(unrelatedKey);
        });
        expect(unrelatedKey.preventDefault).not.toHaveBeenCalled();
        expect(unrelatedKey.stopPropagation).not.toHaveBeenCalled();
        expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['codex', 'off']);
    });

    it('does not add group or roving semantics to ordinary ItemGroup consumers', async () => {
        const screen = await renderScreen(
            <ItemGroupComponent title="Actions">
                <ItemComponent testID="action:first" title="First" onPress={() => {}} />
                <ItemComponent testID="action:second" title="Second" onPress={() => {}} />
            </ItemGroupComponent>,
        );

        expect(screen.findAllByType('View' as never).some((node) => node.props.role === 'radiogroup')).toBe(false);
        expect(screen.findByTestId('action:first')?.props.tabIndex).toBe(0);
        expect(screen.findByTestId('action:second')?.props.tabIndex).toBe(0);
    });
});
