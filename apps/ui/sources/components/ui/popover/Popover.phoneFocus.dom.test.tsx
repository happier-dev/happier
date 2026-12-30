/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from './popoverTestHelpers';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ width: 390 }));

installPopoverCommonModuleMocks({
    reactNative: async () => {
        const nativeWeb = await vi.importActual<typeof import('react-native-web')>('react-native-web');
        const dimensions = () => ({ width: viewport.width, height: 844, scale: 1, fontScale: 1 });
        return {
            ...nativeWeb,
            // Viewport dimensions are a platform boundary; real RNW refs and focus owners run below it.
            Dimensions: {
                get: dimensions,
                addEventListener: nativeWeb.Dimensions.addEventListener.bind(nativeWeb.Dimensions),
            },
            useWindowDimensions: dimensions,
        };
    },
});

const { Popover } = await import('./Popover');
const { HappierControlsInTabOrderContext } = await import('@happier-dev/plugin-ui/presentation');
const { IconButton } = await import('@/components/ui/buttons/IconButton');
const { TextInput } = await import('@/components/ui/text/Text');
const { View, Pressable, Text } = await import('react-native');
const { FollowEditorPanel } = await import('@/components/sessions/follow/FollowEditorPanel');
const { VoiceIslandAnatomy, VoiceOrbAnatomy } = await import('@/components/voice/presence/voicePresenceAnatomy');
const { useCompanionPointerDragSession } = await import('@/components/companion/interaction/useCompanionPointerDragSession');

describe('Popover phone-sheet focus return', () => {
    it('wraps unhandled Search Tab past a programmatic-only action and preserves handled Tab', async () => {
        let completeSearch = true;
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(
                <Popover open phonePresentation="sheet" accessibilityLabel="Actions" onRequestClose={() => {}}>
                    {() => <>
                        <TextInput
                            accessibilityLabel="Search actions"
                            onKeyPress={event => {
                                if (completeSearch && event.nativeEvent.key === 'Tab') event.preventDefault();
                            }}
                        />
                        <button tabIndex={-1}>Programmatic-only action</button>
                    </>}
                </Popover>,
            ));
            const search = document.querySelector<HTMLInputElement>('[aria-label="Search actions"]')!;
            const close = document.querySelector('[data-testid="popover-sheet.close"]');
            const tab = () => new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
            search.focus();
            const handled = tab();
            await act(async () => { search.dispatchEvent(handled); });
            expect(handled.defaultPrevented).toBe(true);
            expect(document.activeElement).toBe(search);

            completeSearch = false;
            await act(async () => { search.dispatchEvent(tab()); });
            expect(document.activeElement).toBe(close);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('keeps the sheet and its header in the Tab order when it opens from a list row that is out of it', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(
                <HappierControlsInTabOrderContext.Provider value={false}>
                    <IconButton testID="row-control" accessibilityLabel="Row control" iconName="check" onPress={() => {}} />
                    <Popover open phonePresentation="sheet" accessibilityLabel="Actions" onRequestClose={() => {}}
                        sheetHeaderAction={<IconButton testID="sheet-done" accessibilityLabel="Done" iconName="check" onPress={() => {}} />}>
                        {() => <IconButton testID="sheet-control" accessibilityLabel="Sheet control" iconName="check" onPress={() => {}} />}
                    </Popover>
                </HappierControlsInTabOrderContext.Provider>,
            ));
            const tabIndex = (id: string) => document.querySelector(`[data-testid="${id}"]`)!.getAttribute('tabindex');
            expect(tabIndex('row-control')).toBe('-1');
            expect(tabIndex('sheet-control')).toBe('0');
            expect(tabIndex('sheet-done')).toBe('0');
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it.each(['panel', 'sheet'] as const)('steps Escape back and closes the whole phone %s on an outside press', async presentation => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const parentClose = vi.fn();
        const outsidePress = vi.fn();
        const pushedView = () => document.querySelector(presentation === 'sheet'
            ? '[data-testid="popover-sheet.back"]'
            : '[data-testid="popover-push.view"]');
        function Harness() {
            const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
            const [open, setOpen] = React.useState(true);
            const [picker, setPicker] = React.useState(false);
            return <>
                <View ref={anchorRef}><Text>Anchor</Text></View>
                <button data-testid="outside-picker" onClick={outsidePress}>Outside picker</button>
                <Popover open={open} anchorRef={anchorRef} phonePresentation={presentation} sheetHeader="none"
                    accessibilityLabel="Add" consumeOutsidePointerDown={false} onRequestClose={() => {
                        parentClose();
                        setOpen(false);
                    }}>
                    {() => <View>
                        <button data-testid="open-picker" onClick={() => setPicker(true)}>Open picker</button>
                        {picker ? <Popover open phonePresentation="sheet" accessibilityLabel="Session type" onRequestClose={() => setPicker(false)}>
                            {() => <Text>Picker choices</Text>}
                        </Popover> : null}
                    </View>}
                </Popover>
            </>;
        }
        const pickerButton = () => document.querySelector<HTMLButtonElement>('[data-testid="open-picker"]');
        try {
            await act(async () => root.render(<Harness />));
            await vi.waitFor(() => expect(pickerButton()).not.toBeNull());
            await act(async () => pickerButton()!.click());
            expect(pushedView()).not.toBeNull();
            await act(async () => {
                document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            expect(pushedView()).toBeNull();
            expect(pickerButton()).not.toBeNull();
            expect(parentClose).not.toHaveBeenCalled();

            await act(async () => pickerButton()!.click());
            expect(pushedView()).not.toBeNull();
            const outside = document.querySelector(presentation === 'sheet' ? '[role="dialog"]' : '[data-testid="outside-picker"]')!;
            await act(async () => {
                const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
                Object.defineProperty(down, 'pointerType', { value: 'mouse' });
                outside.dispatchEvent(down);
                outside.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
            });
            await vi.waitFor(() => expect(parentClose).toHaveBeenCalledOnce());
            if (presentation === 'panel') expect(outsidePress).toHaveBeenCalledOnce();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('dismisses an intelligence sheet through its one header Close control and restores the opener', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        function Harness() {
            const [open, setOpen] = React.useState(false);
            const anchorRef = React.useRef<import('react-native').View>(null);
            return <>
                <View ref={anchorRef}>
                    <button data-testid="intelligence-opener" onClick={() => setOpen(true)}>Info</button>
                </View>
                <Popover open={open} phonePresentation="sheet" sheetBackdrop="none"
                    accessibilityLabel="Info" anchorRef={anchorRef} focusReturnRef={anchorRef}
                    onRequestClose={() => setOpen(false)}>
                    {() => <Text>Language intelligence answer</Text>}
                </Popover>
            </>;
        }
        try {
            await act(async () => root.render(<Harness />));
            const opener = container.querySelector<HTMLButtonElement>('[data-testid="intelligence-opener"]')!;
            for (const activation of ['pointer', 'keyboard'] as const) {
                await act(async () => { opener.focus(); opener.click(); });
                const dialog = document.querySelector('[role="dialog"]')!;
                expect(dialog).not.toBeNull();
                // PRIMITIVES-A11Y-1111 A19 / e42429c0b29: the grabber is decorative;
                // the header owns the sheet's one named Close control.
                expect(dialog.querySelectorAll('[role="button"][aria-label="Close"]')).toHaveLength(1);
                const close = dialog.querySelector<HTMLElement>('[data-testid="popover-sheet.close"]')!;
                expect(close).not.toBeNull();
                await act(async () => {
                    if (activation === 'pointer') {
                        close.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
                        close.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
                        close.click();
                    } else {
                        close.focus();
                        const down = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
                        close.dispatchEvent(down);
                        close.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
                        // jsdom omits a native button's browser-generated keyboard click.
                        if (close.tagName === 'BUTTON' && !down.defaultPrevented) {
                            close.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
                        }
                    }
                });
                await vi.waitFor(async () => {
                    await act(async () => {});
                    expect(document.querySelector('[role="dialog"]')).toBeNull();
                    expect(document.activeElement).toBe(opener);
                });
            }
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('preserves pointer focus on a real RNW opener through drag admission, open and Escape', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        function Harness() {
            const [open, setOpen] = React.useState(false);
            const anchorRef = React.useRef<import('react-native').View>(null);
            const drag = useCompanionPointerDragSession({
                coordinateSpace: 'client', selectors: { handle: '[data-glance-handle]', noDrag: '[data-no-drag]' },
                onDragMove: () => {},
            });
            return <>
                <View ref={(node) => { anchorRef.current = node; drag.dragTargetRef(node); }}
                    {...{ dataSet: { glanceHandle: 'true' } }} {...drag.pointerHandlers}>
                    <Pressable testID="pointer-glance-opener" accessibilityRole="button"
                        onPress={() => { if (!drag.shouldSuppressPress()) setOpen(true); }}>
                        <Text>Voice options</Text>
                    </Pressable>
                </View>
                <Popover open={open} phonePresentation="sheet" accessibilityLabel="Voice"
                    anchorRef={anchorRef} focusReturnRef={anchorRef} onRequestClose={() => setOpen(false)}>
                    {() => <Pressable accessibilityRole="button"><Text>Glance</Text></Pressable>}
                </Popover>
            </>;
        }
        try {
            await act(async () => root.render(<Harness />));
            const opener = container.querySelector<HTMLElement>('[data-testid="pointer-glance-opener"]')!;
            const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 20 });
            await act(async () => {
                opener.dispatchEvent(down);
                // jsdom has no browser pointer-focus default action; apply that OS boundary only
                // when the real drag owner leaves the press uncancelled.
                if (!down.defaultPrevented) opener.focus();
                opener.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 10, clientY: 20 }));
                opener.click();
            });
            expect(down.defaultPrevented).toBe(false);
            const dialog = document.querySelector('[role="dialog"]')!;
            expect(dialog).not.toBeNull();
            expect(dialog.contains(document.activeElement)).toBe(true);
            await act(async () => {
                document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            });
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(document.activeElement).toBe(opener);
            });
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it.each(['voice-island-body', 'voice-orb-body'])('returns to %s inside a non-focusable anchor after close and reopen', async (testId) => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        function Harness() {
            const [open, setOpen] = React.useState(false);
            const anchorRef = React.useRef<import('react-native').View>(null);
            const opener = <button data-testid={testId} onClick={() => setOpen(true)}>Voice options</button>;
            return <>
                {testId === 'voice-island-body'
                    // VoiceIsland owns this non-focusable outer View around its shared anatomy.
                    ? <View ref={anchorRef} collapsable={false}>
                        <VoiceIslandAnatomy width={330} height={58} mark={null} body={opener} transport={null} />
                    </View>
                    : <VoiceOrbAnatomy anchorRef={anchorRef}>{opener}</VoiceOrbAnatomy>}
                <Popover open={open} phonePresentation="sheet" accessibilityLabel="Voice"
                    anchorRef={anchorRef} focusReturnRef={anchorRef} onRequestClose={() => setOpen(false)}>
                    {({ requestClose }) => <button data-testid="close-voice-sheet" onClick={() => requestClose('dismiss')}>Collapse</button>}
                </Popover>
            </>;
        }
        try {
            await act(async () => root.render(<Harness />));
            const opener = container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;
            for (const close of ['collapse', 'escape', 'sheet-close'] as const) {
                await act(async () => { opener.focus(); opener.click(); });
                const dialog = document.querySelector('[role="dialog"]')!;
                expect(dialog).not.toBeNull();
                expect(dialog.contains(document.activeElement)).toBe(true);
                await act(async () => {
                    if (close === 'collapse') document.querySelector<HTMLButtonElement>('[data-testid="close-voice-sheet"]')!.click();
                    else if (close === 'sheet-close') document.querySelector<HTMLButtonElement>('[data-testid="popover-sheet.close"]')!.click();
                    else document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                });
                await vi.waitFor(async () => {
                    await act(async () => {});
                    expect(document.activeElement).toBe(opener);
                });
            }
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});

it.each([
    { width: 900, opener: 'chip' },
    { width: 900, opener: 'overflow' },
    { width: 390, opener: 'chip' },
    { width: 390, opener: 'overflow' },
] as const)('returns Escape or Back focus to the $opener that opened Follow at $width px', async ({ width, opener }) => {
    viewport.width = width;
    const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    installDisconnectedServerSocketBoundary();
    const { serveActionHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
    const { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { useAccountSessionFollowEditorHost } = await import('@/components/sessions/follow/useAccountSessionFollowEditorHost');
    const { ToolbarButton } = await import('@/components/ui/buttons/ToolbarButton');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { FocusReturnProvider } = await import('@/keyboard/focusReturn');
    resetServerFeaturesClientForTests();
    const homes = await serveActionHomes({
        homes: [{ key: 'focus', serverUrl: 'https://follow-focus.example', accountId: 'alice', currentAccount: true }],
        route(request) {
            if (request.path !== '/v1/features') return undefined;
            const response = buildServerFeaturesResponse();
            return Response.json({ ...response, features: { ...response.features,
                sessions: { ...response.features.sessions, enabled: true, following: { enabled: true } } } });
        },
    });
    const address = { serverId: homes.homes.focus.id, sessionId: 'focus-session' };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    function Harness() {
        const [menuOpen, setMenuOpen] = React.useState(false);
        const host = useAccountSessionFollowEditorHost({ ...address, triggerTestId: 'follow-focus-overflow' });
        const chip = React.useRef<import('@happier-dev/plugin-ui/presentation').HappierFocusable>(null);
        const overflow = React.useCallback((node: HTMLButtonElement | null) => {
            host.triggerRef.current = node as unknown as React.ComponentRef<typeof Pressable>;
        }, [host.triggerRef]);
        return <>
            <View ref={host.anchorRef} collapsable={false}>
                <ToolbarButton testID="follow-focus-chip" label="Follow"
                    controlRef={control => { chip.current = control; }}
                    onPress={() => host.openEditor({ address }, chip, 'follow-focus-chip')} />
            </View>
            <button type="button" ref={overflow} data-testid="follow-focus-overflow"
                onClick={() => setMenuOpen(true)}>More</button>
            {menuOpen && <button type="button" onClick={() => {
                setMenuOpen(false);
                void host.openEditor({ address });
            }}>Follow from More</button>}
            {host.editor?.props.frame({
                title: 'Follow', subtitle: 'Updates', mark: null, footer: null,
                body: <button type="button" data-testid="follow-focus-choice">Everything</button>,
            })}
        </>;
    }
    function App() {
        const [followRouteOpen, setFollowRouteOpen] = React.useState(false);
        const navigation = React.useMemo(() => ({
            push: () => setFollowRouteOpen(true),
            pushRetainingCurrent: () => setFollowRouteOpen(true),
            replace: () => setFollowRouteOpen(true),
            back: () => setFollowRouteOpen(false),
        }), []);
        return <FocusReturnProvider>
            <DestinationInstanceHost tabId="phone-follow-focus" ref={{ kind: 'settings', params: {} }}
                pathname="/settings" focused={!followRouteOpen} visible={!followRouteOpen} navigation={navigation}>
                <Harness />
            </DestinationInstanceHost>
            {followRouteOpen && <button type="button" data-testid="follow-focus-choice" onClick={navigation.back}>Back</button>}
        </FocusReturnProvider>;
    }
    try {
        await getServerFeaturesSnapshot({ serverId: address.serverId, force: true });
        await act(async () => root.render(<App />));
        const control = container.querySelector<HTMLElement>('[data-testid="follow-focus-' + opener + '"]')!;
        expect(control).not.toBeNull();
        await act(async () => { control.focus(); control.click(); });
        if (opener === 'overflow') {
            const menuItem = Array.from(container.querySelectorAll('button'))
                .find(button => button.textContent === 'Follow from More')!;
            await act(async () => { menuItem.focus(); menuItem.click(); });
        }
        const choice = () => document.querySelector<HTMLButtonElement>('[data-testid="follow-focus-choice"]');
        await vi.waitFor(() => expect(choice()).not.toBeNull());
        await act(async () => {
            choice()!.focus();
            if (width === 390) {
                choice()!.click();
            } else {
                choice()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            }
        });
        expect(choice()).toBeNull();
        await vi.waitFor(() => expect(document.activeElement).toBe(control));
    } finally {
        await act(async () => root.unmount());
        container.remove();
        await homes.dispose();
        resetServerFeaturesClientForTests();
        viewport.width = 390;
    }
});

it('dismisses Session Follow and suppresses the touch click on its separate More focus-return button (J-B21)', async () => {
    viewport.width = 900;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const more = vi.fn();
    function Harness() {
        const [open, setOpen] = React.useState(false);
        const chipAnchor = React.useRef<React.ComponentRef<typeof View>>(null);
        const moreButton = React.useRef<HTMLButtonElement>(null);
        return <>
            <View ref={chipAnchor} collapsable={false}>
                <button type="button" aria-expanded={open} onClick={() => setOpen(true)}>Follow</button>
            </View>
            <button type="button" ref={moreButton} onClick={more}>More</button>
            {open ? <FollowEditorPanel anchorRef={chipAnchor} focusReturnRef={moreButton}
                title="Follow" subtitle="Session updates" onRequestClose={() => setOpen(false)} footer={null}>
                <button type="button" data-testid="follow-option">Everything</button>
            </FollowEditorPanel> : null}
        </>;
    }
    try {
        await act(async () => root.render(<Harness />));
        const [chip, moreButton] = container.querySelectorAll<HTMLButtonElement>('button');
        await act(async () => { chip.focus(); chip.click(); });
        const option = document.querySelector<HTMLButtonElement>('[data-testid="follow-option"]')!;
        expect(option).not.toBeNull();

        await act(async () => { option.focus(); moreButton.focus(); });
        expect(document.activeElement).toBe(moreButton);
        expect(chip.getAttribute('aria-expanded')).toBe('true');

        const completeTap = () => {
            moreButton.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }),
                { pointerType: 'touch' }));
            return moreButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        };
        let clickDelivered = true;
        await act(async () => { clickDelivered = completeTap(); });
        expect({
            open: chip.getAttribute('aria-expanded'),
            clickDelivered,
            moreActivations: more.mock.calls.length,
        }).toEqual({ open: 'false', clickDelivered: false, moreActivations: 0 });
        await act(async () => { completeTap(); });
        expect(more).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        container.remove();
        viewport.width = 390;
    }
});

it('dismisses a desktop anchored popover only on focus departure, including from a portaled submenu', async () => {
    viewport.width = 1440;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const close = vi.fn();
    function Harness() {
        const [open, setOpen] = React.useState(true);
        const [submenuOpen, setSubmenuOpen] = React.useState(false);
        const trigger = React.useRef<HTMLButtonElement>(null);
        const submenuTrigger = React.useRef<HTMLButtonElement>(null);
        return <>
            <button ref={trigger} data-testid="anchor">Actions</button>
            <button data-testid="outside">Outside</button>
            <Popover open={open} anchor={{ kind: 'view', ref: trigger }} portal={{ web: true }}
                onRequestClose={() => { close(); setOpen(false); }}>
                {() => <button ref={submenuTrigger} data-testid="submenu-anchor" onClick={() => setSubmenuOpen(true)}>More</button>}
            </Popover>
            <Popover open={submenuOpen} anchor={{ kind: 'view', ref: submenuTrigger }} portal={{ web: true }}
                autoFocusOnOpen onRequestClose={() => setSubmenuOpen(false)}>
                {() => <button data-testid="submenu-item">Child action</button>}
            </Popover>
        </>;
    }
    const get = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    try {
        await act(async () => root.render(<Harness />));
        await act(async () => { get('submenu-anchor').focus(); get('anchor').focus(); });
        expect(close).not.toHaveBeenCalled();
        await act(async () => { get('submenu-anchor').focus(); get('submenu-anchor').click(); });
        expect(document.activeElement).toBe(get('submenu-item'));
        expect(close).not.toHaveBeenCalled();
        await act(async () => get('outside').focus());
        expect(close).toHaveBeenCalledOnce();
        expect(document.activeElement).toBe(get('outside'));
    } finally {
        await act(async () => root.unmount());
        container.remove();
        viewport.width = 390;
    }
});

it('keeps a desktop anchored popover open as focus moves into its declared in-page boundary', async () => {
    viewport.width = 1440;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const close = vi.fn();
    function Harness() {
        const trigger = React.useRef<HTMLButtonElement>(null);
        const boundary = React.useRef<HTMLDivElement>(null);
        return <>
            <div ref={boundary}>
                <button ref={trigger}>Customize</button>
                <button data-testid="page-boundary">Related control</button>
            </div>
            <Popover open anchor={{ kind: 'view', ref: trigger }} portal={{ web: true }}
                interactionBoundaryRef={boundary} onRequestClose={close}>
                {() => <button data-testid="menu-item">Change section</button>}
            </Popover>
        </>;
    }
    const get = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    try {
        await act(async () => root.render(<Harness />));
        await act(async () => { get('menu-item').focus(); get('page-boundary').focus(); });
        expect(document.activeElement).toBe(get('page-boundary'));
        expect(close).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        container.remove();
        viewport.width = 390;
    }
});

it.each(['inside label', 'window blur and return'] as const)('keeps an anchored popover open after %s', async cause => {
    viewport.width = 1440;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    function Harness() {
        const [open, setOpen] = React.useState(true);
        const trigger = React.useRef<HTMLButtonElement>(null);
        return <>
            <button ref={trigger} aria-expanded={open}>Actions</button>
            <Popover open={open} anchor={{ kind: 'view', ref: trigger }} portal={{ web: true }}
                onRequestClose={() => setOpen(false)}>
                {() => <>
                    <TextInput accessibilityLabel="Search actions" />
                    <span data-testid="action-group-label">More actions</span>
                </>}
            </Popover>
        </>;
    }
    try {
        await act(async () => root.render(<Harness />));
        const search = document.querySelector<HTMLInputElement>('[aria-label="Search actions"]')!;
        const label = document.querySelector<HTMLElement>('[data-testid="action-group-label"]')!;
        const trigger = container.querySelector('button')!;
        const blurTarget = vi.fn();
        search.addEventListener('focusout', event => blurTarget(event.relatedTarget), { once: true });
        search.focus();
        expect(document.activeElement).toBe(search);
        await act(async () => {
            if (cause === 'inside label') {
                label.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
                // JSDOM leaves the default pointer focus transition to the caller.
                search.blur();
                label.click();
            } else {
                search.blur();
                window.dispatchEvent(new FocusEvent('blur'));
            }
        });
        expect(document.activeElement).toBe(document.body);
        expect(blurTarget).toHaveBeenCalledWith(null);
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(label.isConnected).toBe(true);
        await act(async () => {
            if (cause === 'window blur and return') window.dispatchEvent(new FocusEvent('focus'));
            search.focus();
        });
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        await act(async () => {
            search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        viewport.width = 390;
    }
});
