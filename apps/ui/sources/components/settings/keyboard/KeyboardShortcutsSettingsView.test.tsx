import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook, renderSettingsView, standardCleanup } from '@/dev/testkit';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';

const routerSetParamsSpy = vi.fn();
const modalShowSpy = vi.fn();
const modalAlertSpy = vi.fn();
const routeState = vi.hoisted(() => ({ params: {} as Record<string, string>, height: 20000 }));
let settingsFixture: typeof settingsDefaults;
let capturedShortcutModalProps: {
    defaultValue?: string;
    onResolve: (value: string | null) => void;
} | null = null;

// A window tall enough to hold every command group: the page's group windowing has its own test
// (widgets/NearViewportWindow.test.tsx); these cases drive rows in every group.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Dimensions: { get: () => ({ width: 390, height: routeState.height, scale: 1, fontScale: 1 }) } });
});

vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: true }).module;
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => routeState.params, router: { setParams: routerSetParamsSpy } }).module;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => `${key}${params ? `:${JSON.stringify(params)}` : ''}` });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            show: modalShowSpy,
            alert: modalAlertSpy,
            alertAsync: modalAlertSpy,
        },
    }).module;
});

const account = createProviderSettingsAccountHarness();
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { Switch } = await import('@/components/ui/forms/Switch');

// Load the real owner after boundaries during collection, outside behavior deadlines.
await import('./KeyboardShortcutsSettingsView');

describe('KeyboardShortcutsSettingsView', () => {
    it('lists unbound app destinations and labels unavailable destinations without removing their binding controls', async () => {
        const unavailableId = 'app.destination:missing-destination';
        storage.setState({ settings: { ...settingsFixture, keyboardShortcutOverridesV1: {
            [unavailableId]: [{ binding: 'Alt+Shift+8' }],
        } } });
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        expect(screen.findByTestId('settings-keyboard-shortcut-row-app.destination:sessions')).not.toBeNull();
        expect(screen.findAll(node => node.props.testID === `settings-keyboard-shortcut-row-${unavailableId}`
            && node.props.detail === 'settingsKeyboard.contextUnavailable').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync(`settings-keyboard-shortcut-row-${unavailableId}`);
        await screen.pressByTestIdAsync(`settings-keyboard-shortcut-add-${unavailableId}`);
        await act(async () => { capturedShortcutModalProps?.onResolve('Alt+Shift+9'); });
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1[unavailableId], JSON.stringify(modalAlertSpy.mock.calls))
            .toEqual([{ binding: 'Alt+Shift+8' }, { binding: 'Alt+Shift+9' }]));
    });

    it('changes one Action binding target through the canonical keyboard preference while retaining alternatives', async () => {
        const rules = [{ binding: 'Mod+9', webHost: 'desktop' as const }, { binding: 'Alt+9', targetMode: 'ask' as const }];
        storage.setState({ settings: { ...settingsFixture, keyboardShortcutOverridesV1: { 'action:review.start': rules } } });
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-row-action:review.start');
        expect(screen.findByTestId('settings-keyboard-shortcut-target-action:review.start-0:current')?.props.accessibilityState.checked).toBe(true);
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-target-action:review.start-0:ask');
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1['action:review.start'])
            .toEqual([{ ...rules[0], targetMode: 'ask' }, rules[1]]));
        expect(screen.findByTestId('settings-keyboard-shortcut-target-commandPalette.open-0:current')).toBeFalsy();
    });
    beforeEach(async () => {
        settingsFixture = {
            ...settingsDefaults,
            keyboardSingleKeyShortcutsEnabled: true,
            keyboardShortcutDisabledCommandIdsV1: [],
            keyboardShortcutOverridesV1: {
                'commandPalette.open': [{ binding: 'Mod+K' }],
                'session.new': [{ binding: 'Mod+K' }],
            },
        };
        await account.restore({ settings: settingsFixture, currentAccount: true });
        const { useSettingActionWriter } = await import('@/components/settings/catalog/useSettingActionWriter');
        const writer = await renderHook(() => useSettingActionWriter());
        await vi.waitFor(() => expect(writer.getCurrent().isCurrent()).toBe(true));
        capturedShortcutModalProps = null;
        routeState.params = {};
        routeState.height = 20000;
        modalShowSpy.mockImplementation((config) => {
            capturedShortcutModalProps = config.props as typeof capturedShortcutModalProps;
            return 'shortcut-capture-modal';
        });
    });

    afterEach(async () => {
        standardCleanup();
        await account.reset();
        routerSetParamsSpy.mockClear();
        modalShowSpy.mockReset();
        modalAlertSpy.mockReset();
        capturedShortcutModalProps = null;
    });

    it('renders shortcut toggles, explicit command rows, and conflict diagnostics', async () => {
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);

        expect(screen.findByTestId('settings-keyboard-shortcuts-screen')).toBeTruthy();
        expect(screen.findByTestId('settings-keyboard-shortcuts-enabled')).toBeFalsy();
        expect(screen.findByTestId('settings-keyboard-shortcuts-single-key-enabled')).toBeTruthy();
        expect(screen.findByTestId('settings-keyboard-shortcut-row-commandPalette.open')).toBeTruthy();
        expect(screen.findByTestId('settings-keyboard-shortcut-row-workspace.tab.closeAll')).toBeTruthy();
        expect(screen.findAll(node => node.props.testID === 'settings-keyboard-shortcut-row-commandPalette.open' && node.props.title)[0]?.props.title)
            .toBe('settingsKeyboard.commands.commandPaletteOpen');
        // Closed, a command shows its keys; its controls live inside the expanded row.
        expect(screen.findByTestId('settings-keyboard-shortcut-reset-commandPalette.open')).toBeFalsy();
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-row-commandPalette.open');
        expect(screen.findByTestId('settings-keyboard-shortcut-reset-commandPalette.open')).toBeTruthy();
        // The duplicate Mod+K binding names both commands in one conflict row.
        const conflict = screen.findAll(node => node.props.testID === 'settings-keyboard-shortcuts-conflict-duplicate:commandPalette.open:session.new' && node.props.title)[0];
        expect(conflict?.props.title).toBe('settingsKeyboard.commands.commandPaletteOpen · settingsKeyboard.commands.sessionNew');
    });

    it('keeps a saved Workflow shortcut visible and editable when its recipe is unavailable', async () => {
        const commandId = 'workflow:missing-saved-review';
        storage.setState({ settings: { ...settingsFixture, keyboardShortcutOverridesV1: {
            [commandId]: [{ binding: 'Mod+Shift+9' }],
        } } });
        const { getPluginKeyboardSettingsDeclarations } = await import('./keyboardSettings');
        const { getKeyboardCommand } = await import('@/keyboard/commands');
        const command = getKeyboardCommand(commandId);
        if (!command) throw new Error('Expected the saved Workflow command reference');
        expect(getPluginKeyboardSettingsDeclarations([command])[0]?.settings[commandId]?.anchor).toBe(`keyboard.${commandId}`);
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        await screen.pressByTestIdAsync(`settings-keyboard-shortcut-row-${commandId}`);
        expect(screen.findByTestId(`settings-keyboard-shortcut-reset-${commandId}`)).toBeTruthy();
        await screen.pressByTestIdAsync(`settings-keyboard-shortcut-set-${commandId}`);
        await act(async () => { capturedShortcutModalProps?.onResolve('Alt+Shift+9'); });
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1[commandId])
            .toEqual([{ binding: 'Alt+Shift+9' }]));
    });

    it('mounts and highlights an off-screen Session action requested by Settings search with its catalog title', async () => {
        const { SESSION_ACTION_MARK_UNREAD_ID } = await import('@happier-dev/protocol/sessions/actions/sessionActionIds');
        const commandId = `session.action:${SESSION_ACTION_MARK_UNREAD_ID}`;
        const anchor = `keyboard.${commandId}`;
        routeState.params = { setting: anchor };
        routeState.height = 844;
        const scrollIntoView = vi.fn();
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />, {
            createNodeMock: element => element.props.nativeID === `setting-${anchor}` ? { scrollIntoView } : null,
        });
        expect(screen.findAll(node => node.props.testID === `settings-keyboard-shortcut-row-${commandId}` && node.props.title)[0]?.props.title)
            .toBe('sessionInfo.markSessionUnread');
        expect(screen.findByTestId(`setting-reveal.${anchor}`)).toBeTruthy();
        await vi.waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' })));
    });

    it('reveals the command named in a conflict when Search by Key hides it', async () => {
        storage.setState({ settings: { ...settingsFixture, keyboardShortcutOverridesV1: {
            ...settingsFixture.keyboardShortcutOverridesV1,
            'composer.focus': [{ binding: 'Alt+F' }],
            'session.new': [{ binding: 'Alt+Shift+0' }],
        } } });
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        await screen.pressByTestIdAsync('settings-keyboard-search-by-key');
        await act(async () => { capturedShortcutModalProps?.onResolve('Alt+F'); });

        expect(screen.findByTestId('settings-keyboard-shortcut-row-commandPalette.open')).toBeFalsy();
        expect(screen.findByTestId('settings-keyboard-shortcut-row-composer.focus')).toBeTruthy();
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-row-composer.focus');
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-add-composer.focus');
        await act(async () => { capturedShortcutModalProps?.onResolve('Mod+K'); });
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1['composer.focus'])
            .toEqual([{ binding: 'Alt+F' }, { binding: 'Mod+K' }]));
        await screen.pressByTestIdAsync('settings-keyboard-shortcuts-conflict-duplicate:commandPalette.open:composer.focus');

        expect(screen.findByTestId('settings-keyboard-shortcut-reset-commandPalette.open')).toBeTruthy();
        // The command's own search anchor scrolls it into view and pulses it.
        expect(routerSetParamsSpy).toHaveBeenLastCalledWith({ setting: 'keyboard.commandPalette.open' });
    });

    it('lists commands under their app-area sections and offers reset only when there is something to restore', async () => {
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);

        const sectionTitles = screen.findAllByType(ItemGroup).map((group) => group.props.title);
        expect(sectionTitles).toEqual(expect.arrayContaining([
            'settingsKeyboard.groupApp',
            'settingsKeyboard.groupSessions',
            'settingsKeyboard.groupComposer',
            'settingsKeyboard.groupTranscript',
        ]));

        await screen.pressByTestIdAsync('settings-keyboard-shortcut-row-composer.focus');
        expect(screen.findByTestId('settings-keyboard-shortcut-set-composer.focus')).toBeTruthy();
        expect(screen.findByTestId('settings-keyboard-shortcut-reset-composer.focus')).toBeFalsy();
        // An app default carries no source badge; only a changed or plugin key says where it comes from.
        expect(screen.findByTestId('settings-keyboard-shortcut-source-composer.focus')).toBeFalsy();
    });

    it('updates account settings for switches, per-command disable, and reset', async () => {
        settingsFixture = {
            ...settingsFixture,
            keyboardShortcutDisabledCommandIdsV1: ['commandPalette.open'],
        };
        storage.setState({ settings: settingsFixture });
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);

        expect(screen.findByTestId('settings-keyboard-shortcuts-enabled')).toBeFalsy();

        await screen.pressByTestIdAsync('settings-keyboard-shortcut-row-commandPalette.open');
        const disabledCommandSwitch = screen.findAllByType(Switch).find(node => node.props.testID === 'settings-keyboard-shortcut-enabled-commandPalette.open');
        await act(async () => { disabledCommandSwitch?.props.onValueChange(true); });
        await vi.waitFor(() => expect(storage.getState().settings).toMatchObject({
            keyboardShortcutDisabledCommandIdsV1: [],
        }));

        await screen.pressByTestIdAsync('settings-keyboard-shortcut-reset-commandPalette.open');
        await vi.waitFor(() => expect(storage.getState().settings).toMatchObject({
            keyboardShortcutDisabledCommandIdsV1: [],
            keyboardShortcutOverridesV1: {
                'session.new': [{ binding: 'Mod+K' }],
            },
        }));
    });

    it('opens a shortcut capture modal and stores the resolved binding as a command override', async () => {
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);

        await screen.pressByTestIdAsync('settings-keyboard-shortcut-row-commandPalette.open');
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-set-commandPalette.open');

        expect(modalShowSpy).toHaveBeenCalledWith(expect.objectContaining({
            component: expect.any(Function),
            props: expect.objectContaining({ defaultValue: 'Mod+K' }),
        }));
        expect(capturedShortcutModalProps).toEqual(expect.objectContaining({ defaultValue: 'Mod+K' }));

        await act(async () => {
            capturedShortcutModalProps?.onResolve(' Alt+S ');
        });

        await vi.waitFor(() => expect(storage.getState().settings).toMatchObject({
            keyboardShortcutDisabledCommandIdsV1: [],
            keyboardShortcutOverridesV1: {
                'commandPalette.open': [{ binding: 'Alt+S' }],
                'session.new': [{ binding: 'Mod+K' }],
            },
        }));
    });

    it('searches every alternative by recording a key and clears the filter without changing preferences', async () => {
        storage.setState({ settings: { ...settingsFixture, keyboardShortcutOverridesV1: {
            ...settingsFixture.keyboardShortcutOverridesV1,
            'composer.focus': [{ binding: 'Mod+J' }, { binding: 'Alt+F' }],
        } } });
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        const unchangedSettings = storage.getState().settings;
        await screen.pressByTestIdAsync('settings-keyboard-search-by-key');
        await act(async () => { capturedShortcutModalProps?.onResolve('Alt+F'); });

        expect(screen.findByTestId('settings-keyboard-shortcut-row-composer.focus')).toBeTruthy();
        expect(screen.findByTestId('settings-keyboard-shortcut-row-commandPalette.open')).toBeFalsy();
        expect(storage.getState().settings).toBe(unchangedSettings);
        await screen.pressByTestIdAsync('settings-keyboard-search-clear');
        expect(screen.findByTestId('settings-keyboard-shortcut-row-commandPalette.open')).toBeTruthy();
    });

    it('adds and removes an alternative through Settings while preserving existing rule context', async () => {
        const originalRule = { binding: 'Mod+K', webHost: 'desktop' as const, allowInEditable: true };
        storage.setState({ settings: { ...settingsFixture, keyboardShortcutOverridesV1: {
            ...settingsFixture.keyboardShortcutOverridesV1,
            'commandPalette.open': [originalRule],
        } } });
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-row-commandPalette.open');
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-add-commandPalette.open');
        await act(async () => { capturedShortcutModalProps?.onResolve('Mod+Shift+K'); });
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1['commandPalette.open'])
            .toEqual([originalRule, { binding: 'Mod+Shift+K' }]));
        expect(screen.findByTestId('settings-keyboard-shortcut-binding-commandPalette.open-1')).toBeTruthy();
        expect(screen.findByTestId('settings-keyboard-shortcut-source-commandPalette.open')).toBeTruthy();
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-remove-commandPalette.open-0');
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1['commandPalette.open'])
            .toEqual([{ binding: 'Mod+Shift+K' }]));
    });

    it.each([false, true])('preserves the Off choice (%s) when removing both saved alternatives', async (off) => {
        const commandId = 'commandPalette.open';
        const disabled = off ? ['session.new', commandId] : ['session.new'];
        storage.setState({ settings: {
            ...settingsFixture,
            keyboardShortcutDisabledCommandIdsV1: disabled,
            keyboardShortcutOverridesV1: {
                ...settingsFixture.keyboardShortcutOverridesV1,
                [commandId]: [{ binding: 'Alt+Shift+8' }, { binding: 'Alt+Shift+9' }],
            },
        } });
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const { getEffectiveKeyboardBindings } = await import('@/keyboard/runtime');
        const rowId = `settings-keyboard-shortcut-row-${commandId}`;
        const removeId = `settings-keyboard-shortcut-remove-${commandId}-0`;
        const first = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        await first.pressByTestIdAsync(rowId);
        await first.pressByTestIdAsync(removeId);
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1[commandId])
            .toEqual([{ binding: 'Alt+Shift+9' }]));
        expect(storage.getState().settings.keyboardShortcutDisabledCommandIdsV1).toEqual(disabled);
        await first.unmount();

        const second = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        await second.pressByTestIdAsync(rowId);
        await second.pressByTestIdAsync(removeId);
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1)
            .toEqual({ 'session.new': [{ binding: 'Mod+K' }] }));
        expect(storage.getState().settings.keyboardShortcutDisabledCommandIdsV1).toEqual(disabled);
        expect(storage.getState().settings.keyboardSingleKeyShortcutsEnabled).toBe(true);
        await second.unmount();

        const reopened = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        await reopened.pressByTestIdAsync(rowId);
        const toggle = reopened.findAllByType(Switch).find(node => node.props.testID === `settings-keyboard-shortcut-enabled-${commandId}`);
        expect(toggle?.props.value).toBe(!off);
        const effective = getEffectiveKeyboardBindings(commandId, storage.getState().settings.keyboardShortcutOverridesV1);
        expect(effective).toEqual(getEffectiveKeyboardBindings(commandId, {}));
    });

    it('offers no shortcut control for an Action the keyboard cannot run', async () => {
        const { ActionSettingsDetailContent } = await import('../actions/ActionSettingsDetailView');
        const screen = await renderSettingsView(<ActionSettingsDetailContent actionId="webhooks.call" />);
        expect(screen.findByTestId('settings-actions:action:webhooks.call:header')).toBeTruthy();
        expect(screen.findAllByTestId('settings-actions:action:webhooks.call:shortcut')).toHaveLength(0);
        expect(storage.getState().settings.keyboardShortcutOverridesV1['action:webhooks.call']).toBeUndefined();
    });

    it('assigns a catalog Action shortcut on the Action\'s page through the same Keyboard preference', async () => {
        const commandId = 'action:session.stop';
        const { ActionSettingsDetailContent } = await import('../actions/ActionSettingsDetailView');
        const actionScreen = await renderSettingsView(<ActionSettingsDetailContent actionId="session.stop" />);
        await actionScreen.pressByTestIdAsync('settings-actions:action:session.stop:shortcut');
        await act(async () => { capturedShortcutModalProps?.onResolve('Mod+Shift+9'); });
        await vi.waitFor(() => expect(storage.getState().settings.keyboardShortcutOverridesV1[commandId])
            .toEqual([{ binding: 'Mod+Shift+9' }]));
        await vi.waitFor(() => expect(actionScreen.findAllByTestId('settings-actions:action:session.stop:shortcut:keys').length).toBeGreaterThan(0));
        actionScreen.unmount();
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const keyboardScreen = await renderSettingsView(<KeyboardShortcutsSettingsView />);
        await keyboardScreen.pressByTestIdAsync(`settings-keyboard-shortcut-row-${commandId}`);
        await keyboardScreen.pressByTestIdAsync(`settings-keyboard-shortcut-set-${commandId}`);
        expect(capturedShortcutModalProps?.defaultValue).toBe('Mod+Shift+9');
        await act(async () => { capturedShortcutModalProps?.onResolve(null); });
    });

    it('shows an alert and leaves settings untouched when a custom shortcut is invalid', async () => {
        const { KeyboardShortcutsSettingsView } = await import('./KeyboardShortcutsSettingsView');
        const screen = await renderSettingsView(<KeyboardShortcutsSettingsView />);

        const unchangedSettings = storage.getState().settings;

        await screen.pressByTestIdAsync('settings-keyboard-shortcut-row-commandPalette.open');
        await screen.pressByTestIdAsync('settings-keyboard-shortcut-set-commandPalette.open');

        await act(async () => {
            capturedShortcutModalProps?.onResolve('Shift+');
        });

        expect(modalAlertSpy).toHaveBeenCalledWith(
            'settingsKeyboard.setShortcutInvalidTitle',
            'settingsKeyboard.setShortcutInvalidMessage',
        );
        expect(storage.getState().settings).toBe(unchangedSettings);
    });
});
