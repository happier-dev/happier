import * as React from 'react';
import type { TextInput } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { act, renderScreen } from '@/dev/testkit';
import { BrowserPresenceFooter } from '@/components/browser/copresence/BrowserPresenceCapsule';
import { useBrowserSoftKeyboard } from '@/components/browser/streamed/useBrowserSoftKeyboard';
import { RemoteViewerControlBar, RemoteViewerHandBackScope, useRemoteViewerHandBackOffer } from './RemoteViewerControlBar';
import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { Typography } from '@/constants/Typography';
import { useRemoteViewerActions } from '@happier-dev/plugin-ui/presentation';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// The browser's hardware media queries are the platform boundary; the shared primary-pointer owner
// classifies them for real underneath.
const pointer = vi.hoisted(() => ({ coarse: true }));
Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: query === '(pointer: coarse)' || query === '(hover: none)' ? pointer.coarse
        : query === '(pointer: fine)' || query === '(hover: hover)' ? !pointer.coarse : false,
    media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
}) });

function Bar(props: Readonly<{ enabled?: boolean; onCoverChange?: (height: number) => void }>) {
    const actions = useRemoteViewerActions({ enabled: true, sendGesture: () => {} });
    return <RemoteViewerControlBar enabled={props.enabled ?? true} onCoverChange={props.onCoverChange} actions={actions} testID="controls" controls={{
        mode: 'direct', setMode: () => {}, resetZoom: () => {},
    }} />;
}

describe('remote viewer control bar', () => {
    it('keeps observation and Hand back in the presence footer until interruption is resolved', async () => {
        pointer.coarse = true;
        const onHandBack = vi.fn();
        const onCheckAgain = vi.fn();
        const render = (interruptedCompletion: 'unknown' | null) => <RemoteViewerHandBackScope>
            <Bar />
            <BrowserPresenceFooter frameTestID="footer" testID="presence"
                presence={{ kind: 'human', controlEpoch: 2, interruptedCompletion }}
                agent={{ agentId: null, name: 'Agent' }} onHandBack={onHandBack} onCheckAgain={onCheckAgain} />
        </RemoteViewerHandBackScope>;
        const screen = await renderScreen(render('unknown'));
        expect(screen.getTextContent()).toContain(t('browserPresence.lastActionMayHaveLanded'));
        await screen.pressByTestIdAsync('presence-check-again');
        expect(onCheckAgain).toHaveBeenCalledOnce();
        expect(screen.findHostByTestId('presence-hand-back')).toBeTruthy();
        expect(screen.findHostByTestId('controls-surface-hand-back')).toBeNull();
        await screen.update(render(null));
        expect(screen.findHostByTestId('footer')).toBeNull();
        expect(screen.findHostByTestId('controls-surface-hand-back')).toBeTruthy();
    });

    it('publishes exactly the visible viewer controls for Browser and Computer and retires hidden control addresses', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://viewer-controls.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        pointer.coarse = true;
        let selectedMode = 'direct';
        let resetCount = 0;
        let keyboard!: ReturnType<typeof useBrowserSoftKeyboard>;
        let nativeFocused = false;
        function Host({ enabled = true }: Readonly<{ enabled?: boolean }>) {
            const [mode, setMode] = React.useState<'direct' | 'trackpad'>('direct');
            selectedMode = mode;
            const actions = useRemoteViewerActions({ enabled, sendGesture: () => {} });
            keyboard = useBrowserSoftKeyboard({ enabled, manual: true, target: null,
                sendText: actions.sendText, sendKey: actions.sendKey });
            const commands = useCurrentUiContextComposedCommands();
            usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
            return <RemoteViewerControlBar enabled={enabled} actions={{ ...actions, keyboard }} testID="controls" controls={{ mode,
                setMode, resetZoom: () => { resetCount += 1; } }} />;
        }
        const screen = await renderMountedCurrentUiContext(<Host />);
        // The native focus target is the system boundary; keyboard intent and state remain real.
        const focusTarget = {
            focus: () => { nativeFocused = true; keyboard.sentinelProps.onFocus?.({} as Parameters<NonNullable<typeof keyboard.sentinelProps.onFocus>>[0]); },
            blur: () => { nativeFocused = false; keyboard.sentinelProps.onBlur?.({} as Parameters<NonNullable<typeof keyboard.sentinelProps.onBlur>>[0]); },
            setNativeProps: () => {},
        };
        keyboard.inputRef(focusTarget as unknown as TextInput);
        const executor = createDefaultActionExecutor();
        const caller = { serverId: server.id, surface: 'agent' as const, authority: 'account_automation' as const };
        async function inventory() {
            const read = await executor.execute('ui.current_context.read', {}, caller);
            if (!read.ok) throw new Error(read.errorCode);
            return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
        }
        async function invoke(title: string) {
            const command = (await inventory()).find(row => row.title === title);
            expect(command, title).toBeDefined();
            await act(async () => expect(await executor.execute('ui.current_context.command.invoke', { commandId: command!.id }, caller)).toMatchObject({ ok: true }));
            return command!.id;
        }
        const tabs = [t('browserPresence.remoteControls.touch'), t('browserPresence.remoteControls.modifiers'),
            t('browserPresence.remoteControls.arrows'), t('browserPresence.remoteControls.clipboard')];
        try {
            // At rest the bar is one row: its drawers and the keyboard, no drawer's own controls.
            expect((await inventory()).map(row => row.title).sort()).toEqual([...tabs, t('browserPresence.interaction.showKeyboard')].sort());
            await invoke(t('browserPresence.interaction.showKeyboard'));
            expect(nativeFocused).toBe(true);
            await screen.pressByTestIdAsync('controls-keyboard');
            expect(nativeFocused).toBe(false);
            await invoke(t('browserPresence.remoteControls.touch'));
            expect((await inventory()).map(row => row.title).sort()).toEqual([...tabs,
                t('browserPresence.stream.directMode'), t('browserPresence.stream.trackpadMode'), t('browserPresence.stream.resetZoom'),
                t('browserPresence.interaction.showKeyboard')].sort());
            const trackpadAddress = await invoke(t('browserPresence.stream.trackpadMode'));
            expect(selectedMode).toBe('trackpad');
            await screen.pressByTestIdAsync('controls-mode:direct');
            expect(selectedMode).toBe('direct');
            await invoke(t('browserPresence.stream.resetZoom'));
            expect(resetCount).toBe(1);
            await screen.pressByTestIdAsync('controls-reset-zoom');
            expect(resetCount).toBe(2);
            await invoke(t('browserPresence.remoteControls.arrows'));
            expect(screen.findByTestId('controls-key-ArrowLeft')).not.toBeNull();
            expect(screen.findByTestId('controls-key-PageDown')).not.toBeNull();
            expect((await inventory()).map(row => row.title).sort()).toEqual([...tabs, t('browserPresence.interaction.showKeyboard')].sort());
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: trackpadAddress }, caller)).toMatchObject({ ok: false });
            await screen.update(<Host enabled={false} />);
            expect(await inventory()).toEqual([]);
        } finally {
            await screen.unmount();
            await home.dispose();
        }
    });

    it('stands over the picture only for a finger; a mouse and keyboard drive the picture directly', async () => {
        pointer.coarse = false;
        const precise = await renderScreen(<Bar />);
        try { expect(precise.findHostByTestId('controls')).toBeFalsy(); } finally { await precise.unmount(); }
        pointer.coarse = true;
        const touch = await renderScreen(<Bar />);
        try { expect(touch.findHostByTestId('controls')).toBeTruthy(); } finally { await touch.unmount(); }
    });

    it('stands over the picture only while this viewer controls it; a passive viewer sees the page alone', async () => {
        pointer.coarse = true;
        function Passive() {
            const actions = useRemoteViewerActions({ enabled: false, sendGesture: () => {} });
            return <RemoteViewerControlBar enabled={false} actions={actions} testID="controls" controls={{
                mode: 'direct', setMode: () => {}, resetZoom: () => {},
            }} />;
        }
        const passive = await renderScreen(<Passive />);
        try { expect(passive.findHostByTestId('controls')).toBeFalsy(); } finally { await passive.unmount(); }
    });
});

type HostNode = Readonly<{ props: Record<string, unknown>; parent: HostNode | null; findAll: (predicate: (node: HostNode) => boolean) => HostNode[] }>;
function flatStyle(style: unknown): Record<string, unknown> {
    return Array.isArray(style) ? Object.assign({}, ...style.map(flatStyle)) : style && typeof style === 'object' ? style as Record<string, unknown> : {};
}

describe('remote viewer control bar glass craft', () => {
    it('marks an open drawer and a held modifier with the tab bars\' selection pill, the lock dot inside the key', async () => {
        pointer.coarse = true;
        const screen = await renderScreen(<Bar />);
        try {
            expect(screen.findHostByTestId('controls-tabs:modifiers-selection')).toBeFalsy();
            await screen.pressByTestIdAsync('controls-tabs:modifiers');
            // The open drawer's tab wears the tab bars' own pill (TabBarSelectionPill), not a round disc of its own.
            const tab = screen.findHostByTestId('controls-tabs:modifiers') as unknown as HostNode;
            const pill = screen.findHostByTestId('controls-tabs:modifiers-selection') as unknown as HostNode;
            expect(pill).toBeTruthy();
            expect(tab.findAll(node => node === pill)).toHaveLength(1);
            expect(flatStyle(pill.props.style)).toMatchObject({ position: 'absolute', top: 0, bottom: 0, opacity: 0.05 });
            // A double tap holds the modifier: its dot stands inside its own key, under the glyph, never past its foot.
            await screen.pressByTestIdAsync('controls-modifier-shift');
            await screen.pressByTestIdAsync('controls-modifier-shift');
            const key = screen.findHostByTestId('controls-modifier-shift') as unknown as HostNode;
            const dot = screen.findHostByTestId('controls-modifier-shift-lock') as unknown as HostNode;
            expect(dot).toBeTruthy();
            expect(key.findAll(node => node === dot)).toHaveLength(1);
            expect(screen.findHostByTestId('controls-modifier-shift-selection')).toBeTruthy();
            // The glyph and its dot are one group centred in the key (the pill spans the key's height, so its rim is
            // the key's foot): the dot stands clear of the rim, the glyph lifted over it.
            const metrics = resolveTabBarMetrics('regular', false);
            const dotStyle = flatStyle(dot.props.style);
            const dotBottom = Number(dotStyle.bottom);
            const glyph = screen.findHostByTestId('controls-modifier-shift-glyph') as unknown as HostNode;
            const lift = -Number((flatStyle(glyph.props.style).transform as { translateY?: number }[] | undefined)?.[0]?.translateY ?? 0);
            expect(dotBottom).toBeGreaterThanOrEqual(3);
            expect(metrics.tabPaddingVertical - lift).toBe(dotBottom);
            expect(metrics.tabPaddingVertical + lift - (dotBottom + Number(dotStyle.height))).toBeGreaterThanOrEqual(2);
        } finally { await screen.unmount(); }
    });

    it('rests as the presence capsule, its state and Hand back in the bar\'s quiet control label, not a title', async () => {
        pointer.coarse = true;
        const offer = { title: 'You have control', label: 'Hand back', onPress: () => {} };
        function Offer() { useRemoteViewerHandBackOffer(offer); return null; }
        const screen = await renderScreen(<RemoteViewerHandBackScope><Offer /><Bar /></RemoteViewerHandBackScope>);
        try {
            const key = screen.findHostByTestId('controls-surface-hand-back') as unknown as HostNode;
            const [text] = key.findAll(node => typeof flatStyle(node.props.style).fontSize === 'number');
            expect(flatStyle(text!.props.style).fontSize).toBe(Typography.variant('label').fontSize);
            const state = screen.findHostByTestId('controls-state') as unknown as HostNode;
            expect(state.props.numberOfLines).toBe(1);
            expect(flatStyle(state.props.style).fontSize).toBe(Typography.variant('label').fontSize);
            expect(screen.getTextContent()).toContain('You have control');
        } finally { await screen.unmount(); }
    });

    it('floats the capsule on the stage\'s foot with no band held around it, so a drawer grows upward and the icon row never moves', async () => {
        pointer.coarse = true;
        const screen = await renderScreen(<Bar />);
        // What stands between the capsule and the bar's box, which stands on the stage's foot over the picture.
        const bands = () => {
            let node = (screen.findHostByTestId('controls-surface') as unknown as HostNode).parent;
            let above = 0;
            let below = 0;
            while (node && node.props.testID !== 'controls') {
                const style = flatStyle(node.props.style);
                above += Number(style.paddingTop ?? 0);
                below += Number(style.paddingBottom ?? 0);
                node = node.parent;
            }
            return { above, below };
        };
        try {
            const closed = bands();
            // Only the floating bars' own top gap: no dead band of the closed drawer's room over the picture.
            expect(closed.above).toBe(4);
            await screen.pressByTestIdAsync('controls-tabs:arrows');
            // The icon row keeps its place over the foot (the drawer stands above it, inside the grown glass).
            expect(bands()).toEqual(closed);
            const bar = screen.findHostByTestId('controls') as unknown as HostNode;
            const rows = bar.findAll(node => node.props.testID === 'controls-drawer' || node.props.testID === 'controls-row');
            expect([...new Set(rows.map(node => node.props.testID))]).toEqual(['controls-drawer', 'controls-row']);
        } finally { await screen.unmount(); }
    });

    it('reports the stage foot it covers while it stands, and nothing once it goes', async () => {
        pointer.coarse = true;
        const covers: number[] = [];
        const onCoverChange = (height: number) => { covers.push(height); };
        const screen = await renderScreen(<Bar onCoverChange={onCoverChange} />);
        await act(async () => screen.findHostByTestId('controls')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 600, width: 390, height: 100 } } }));
        expect(covers.at(-1)).toBe(100);
        await screen.update(<Bar onCoverChange={onCoverChange} enabled={false} />);
        expect(covers.at(-1)).toBe(0);
        await screen.unmount();
    });

    it('floats the capsule clear of the system region like every floating tab bar', async () => {
        pointer.coarse = true;
        const { SafeAreaInsetsContext } = await import('react-native-safe-area-context');
        const screen = await renderScreen(<SafeAreaInsetsContext.Provider value={{ top: 0, left: 0, right: 0, bottom: 34 }}><Bar /></SafeAreaInsetsContext.Provider>);
        try {
            let node = screen.findHostByTestId('controls-surface') as unknown as HostNode | null;
            let padding: unknown;
            while (node && padding === undefined) { padding = flatStyle(node.props.style).paddingBottom; node = node.parent; }
            // The canonical floating bar clearance (resolveFloatingTabBarBottomPadding): the inset plus its float gap.
            expect(padding).toBe(34 + 8);
        } finally { await screen.unmount(); }
    });
});

describe('remote viewer keyboard toggle', () => {
    it('hides on a second pointer click even when the browser would blur the sentinel before click', async () => {
        let keyboard!: ReturnType<typeof useBrowserSoftKeyboard>;
        let nativeFocused = false;
        function Host() {
            const actions = useRemoteViewerActions({ enabled: true, sendGesture: () => {} });
            keyboard = useBrowserSoftKeyboard({ enabled: true, manual: true, target: null,
                sendText: actions.sendText, sendKey: actions.sendKey });
            return <RemoteViewerControlBar enabled actions={{ ...actions, keyboard }} testID="controls" controls={{
                mode: 'direct', setMode: () => {}, resetZoom: () => {},
            }} />;
        }
        const screen = await renderScreen(<Host />);
        // TextInput and the browser's default focus transfer are the platform boundary.
        const host = {
            focus: () => { nativeFocused = true; keyboard.sentinelProps.onFocus?.({} as Parameters<NonNullable<typeof keyboard.sentinelProps.onFocus>>[0]); },
            blur: () => { nativeFocused = false; keyboard.sentinelProps.onBlur?.({} as Parameters<NonNullable<typeof keyboard.sentinelProps.onBlur>>[0]); },
            setNativeProps: () => {},
        };
        keyboard.inputRef(host as unknown as TextInput);
        const click = async () => {
            let prevented = false;
            const control = screen.findHostByTestId('controls-keyboard')!;
            await act(async () => { control.props.onPointerDown?.({ preventDefault: () => { prevented = true; } }); });
            if (!prevented) await act(async () => { host.blur(); });
            // RNW delays press-in until after the browser's default focus transfer.
            await act(async () => { control.props.onPressIn?.({ preventDefault: () => {} }); });
            await act(async () => { screen.findByTestId('controls-keyboard')?.props.onPress(); });
        };
        try {
            await click();
            expect(nativeFocused).toBe(true);
            expect(keyboard.focused).toBe(true);
            await click();
            expect(nativeFocused).toBe(false);
            expect(keyboard.focused).toBe(false);
            await click();
            expect(nativeFocused).toBe(true);
        } finally { await screen.unmount(); }
    });
});
