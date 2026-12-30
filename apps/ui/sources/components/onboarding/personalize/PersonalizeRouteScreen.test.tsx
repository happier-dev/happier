import * as React from 'react';
import { act } from 'react-test-renderer';
import type { ReactTestInstance } from 'react-test-renderer';
import { Platform, StyleSheet } from 'react-native';
import { PUSH_NOTIFICATION_NATIVE_CALL_TIMEOUT_MS } from '@/activity/notifications/permission/pushNotificationAccess';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import type { PersonalizeFlow } from './usePersonalizeFlow';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { loadNotificationsSettingsActionExecutorForTests } from '@/components/settings/notifications/notificationsSettingsCatalogTestHarness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const themeHomes = createHomeGovernanceHarness();
let themeConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

async function admitPersonalizeAccount() {
    installHomeGovernanceBoundaries(themeHomes);
    await themeHomes.addHome({ name: 'Personalize', serverUrl: 'https://personalize-route.test', accountId: 'alice', currentAccount: true });
    await loadSyncSingletonForTests();
    themeConnection = await restoreServerAccountForTest({ serverUrl: 'https://personalize-route.test', accountId: 'alice', request: themeHomes.request });
    return { serverId: themeConnection.serverId, accountId: 'alice' };
}

const boundary = vi.hoisted(() => ({ width: 1440, height: 940, notificationGranted: false, notificationQueryFails: false, requestNotificationPermission: vi.fn(), setTheme: vi.fn() }));
const requestNativeNotificationPermission = vi.hoisted(() => vi.fn());
vi.mock('expo-notifications', () => ({
    getPermissionsAsync: async () => ({ status: 'undetermined', granted: false, canAskAgain: true }),
    requestPermissionsAsync: requestNativeNotificationPermission,
}));
// OS notification permission is an external boundary; the diagnostics hook and step remain real.
vi.mock('@tauri-apps/plugin-notification', () => ({
    isPermissionGranted: async () => {
        if (boundary.notificationQueryFails) throw new Error('OS permission query unavailable');
        return boundary.notificationGranted;
    },
    requestPermission: async () => { boundary.requestNotificationPermission(); boundary.notificationGranted = true; return 'granted'; },
    sendNotification: vi.fn(),
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        useWindowDimensions: () => ({ width: boundary.width, height: boundary.height, scale: 1, fontScale: 1 }),
        Appearance: { getColorScheme: () => 'light' },
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({ runtime: { setTheme: boundary.setTheme } });
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ settleTimingCallbacks: true });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => ({ page: 'tools' }) }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
// The vendor Markdown SDK is a boundary; the route still renders real transcript samples below it.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (value: string) => [{ text: value }],
}));
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: vi.fn() }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn(async () => {}) }));

const actionExecutorBridge = await loadNotificationsSettingsActionExecutorForTests();
afterAll(() => actionExecutorBridge.dispose());
const { PersonalizeRouteScreen } = await import('./PersonalizeRouteScreen');
const { PersonalizeStepBody } = await import('./PersonalizeStepBody');
const { ToolStylePreview } = await import('@/components/settings/session/SessionSettingPreviews');
// React.memo's FunctionComponent overload omits the runtime .type field; the renderer uses it.
const ToolStylePreviewBody = (ToolStylePreview as React.MemoExoticComponent<React.FunctionComponent<React.ComponentProps<typeof ToolStylePreview>>>).type;
const { usePersonalizeSetupItem } = await import('./usePersonalizeSetupItem');
const { Modal } = await import('@/modal');
// The app root mounts the one subscriber that paints the try-on preview (app/_layout.tsx); the route relies on it.
const { ThemeProfileRuntimeSync } = await import('@/theme/ThemeProfileRuntimeSync');
const { ModalCardFrame } = await import('@/modal/components/card/ModalCardFrame');
const { resolveCustomModalPresentation } = await import('@/modal/components/customModalChrome');

// Measure the host's horizontal layout inputs, excluding tile-internal padding.
function leadingInset(node: ReactTestInstance, boundary: ReactTestInstance): number {
    let inset = 0;
    let current: ReactTestInstance | null = node;
    while (current && current !== boundary) {
        if (typeof current.type === 'string') {
            const style = StyleSheet.flatten(current.props.style) ?? {};
            inset += Number(style.marginLeft ?? style.marginHorizontal ?? 0)
                + Number(style.paddingLeft ?? style.paddingHorizontal ?? 0);
        }
        current = current.parent;
    }
    return inset;
}

function workspace(phone: boolean): WorkspaceNavigationContextValue {
    return {
        active: true,
        state: createWorkspaceState({ id: 'personalize', target: { kind: 'personalize', params: {} }, pinned: false, preview: true }),
        phone: phone ? { catalog: [], onTab: true, openHref: () => true, activateTab: () => {}, closeTab: () => {} } : null,
        canGoBack: false, canGoForward: false, openHref: () => true,
        activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
        navigationForTab: () => { throw new Error('Unexpected tab navigation'); },
        registerBackStep: () => () => {}, back: () => {}, forward: () => {},
    };
}

function route(phone: boolean) {
    return <WorkspaceNavigationProvider value={workspace(phone)}><ThemeProfileRuntimeSync /><PersonalizeRouteScreen /></WorkspaceNavigationProvider>;
}

afterEach(async () => { standardCleanup();
    await themeConnection?.dispose(); themeConnection = undefined;
    await themeHomes.reset();
    boundary.width = 1440; boundary.height = 940; boundary.notificationGranted = false;
    boundary.notificationQueryFails = false;
    boundary.requestNotificationPermission.mockClear(); vi.mocked(Modal.show).mockClear();
    vi.mocked(Modal.confirm).mockResolvedValue(false);
    boundary.setTheme.mockClear();
    setReducedMotionPreferenceOverride(null); vi.unstubAllGlobals(); });
describe('Personalize responsive route', () => {
    it('previews work rows with the Account status words and follows their changes', async () => {
        storage.setState({ settings: { ...settingsDefaults, sessionListStatusWords: true }, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        const screen = await renderScreen(route(false));
        const flow = (): PersonalizeFlow => screen.root.findByType(PersonalizeStepBody).props.flow;
        await act(async () => { flow().open('work'); });
        const words = () => screen.root.findAll(node => typeof node.type === 'string'
            && node.props.testID === 'session-row-layout-preview-status-word');
        expect(words().length).toBeGreaterThan(0);
        await act(async () => { storage.getState().applySettingsLocal({ sessionListStatusWords: false }); });
        expect(words()).toHaveLength(0);
    });
    it('puts desktop starting choices on the stage and their exact changes in narration with one selection owner', async () => {
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        setReducedMotionPreferenceOverride(true);
        const account = storage.getState().settings;
        const screen = await renderScreen(route(false));
        const flow = (): PersonalizeFlow => screen.root.findByType(PersonalizeStepBody).props.flow;
        await act(async () => { flow().open('style'); });
        // These are the real frame's two product regions, not a retained component or style flag.
        const stage = screen.findHostByTestId('personalize-flow-stage-host')!;
        expect(stage).not.toBeNull();
        for (const id of ['keep', 'activity', 'conversation', 'detail']) {
            const matches = stage.findAll(node => typeof node.type === 'string' && node.props.testID === `personalize-flow-style:${id}`);
            expect(matches).toHaveLength(1);
            expect(screen.root.findAll(node => typeof node.type === 'string' && node.props.testID === `personalize-flow-style:${id}`)).toHaveLength(1);
        }
        const narration = screen.findHostByTestId('personalize-flow-narration-scroll')!;
        expect(narration.findAll(node => typeof node.type === 'string' && String(node.props.testID).startsWith('personalize-flow-style:'))).toHaveLength(0);
        await screen.pressByTestIdAsync('personalize-flow-style:detail');
        expect(flow().style).toBe('detail');
        expect(narration.findAll(node => typeof node.type === 'string' && String(node.props.testID).startsWith('personalize-flow-style-change-')).length).toBeGreaterThan(0);
        expect(storage.getState().settings).toBe(account);
    });
    it('shows all phone starting styles with real tool previews and chooses without writing Account settings', async () => {
        boundary.width = 390;
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        setReducedMotionPreferenceOverride(true);
        const account = storage.getState().settings;
        const screen = await renderScreen(route(true));
        const flow = (): PersonalizeFlow => screen.root.findByType(PersonalizeStepBody).props.flow;
        await act(async () => { flow().open('style'); });
        for (const id of ['keep', 'activity', 'conversation', 'detail']) {
            const tile = screen.findHostByTestId(`personalize-sheet-style:${id}`)!;
            expect(tile).not.toBeNull();
            // react-test-renderer exposes a memo component's rendered function, not its wrapper.
            expect(tile.findAllByType(ToolStylePreviewBody)).toHaveLength(1);
        }
        await screen.pressByTestIdAsync('personalize-sheet-style:detail');
        expect(flow().style).toBe('detail');
        expect(storage.getState().settings).toBe(account);
    });
    it('counts the optional phone style step as Optional, not as a numbered step, like the desktop heading', async () => {
        boundary.width = 390;
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(route(true));
        const flow = (): PersonalizeFlow => screen.root.findByType(PersonalizeStepBody).props.flow;
        expect(screen.getTextContent()).toContain('personalize.stepCounter');
        await act(async () => { flow().open('style'); });
        expect(screen.getTextContent()).toContain(t('personalize.styleEyebrow'));
        expect(screen.getTextContent()).not.toContain('personalize.stepCounter');
    });
    it.each([false, true])('keeps choice groups flush with their already-inset narrative column (phone=%s)', async (phone) => {
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        setReducedMotionPreferenceOverride(true);
        boundary.width = phone ? 390 : 1440;
        const screen = await renderScreen(route(phone));
        const body = screen.root.findByType(PersonalizeStepBody);
        const tiles = screen.findHostByTestId(`${phone ? 'personalize-sheet' : 'personalize-flow'}-tools:activity_feed`)!;
        expect(tiles).not.toBeNull();
        expect(leadingInset(tiles, body)).toBe(0);
    });

    it.each([940, 600])('lets the Home Look sheet fit its modal height at viewport height %s', async (height) => {
        boundary.width = 390;
        boundary.height = height;
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        setReducedMotionPreferenceOverride(true);
        function CardProbe() {
            const item = usePersonalizeSetupItem({ onDismiss: () => {} });
            return item?.renderTile({ open: () => {} }) ?? null;
        }
        const card = await renderScreen(<WorkspaceNavigationProvider value={workspace(true)}><CardProbe /></WorkspaceNavigationProvider>);
        await card.pressByTestIdAsync('hub-setup.personalize.action');
        const config = vi.mocked(Modal.show).mock.calls.at(-1)![0];
        const Content = config.component;
        // The sheet publishes its footer through the chrome the modal host applies to the frame.
        function SheetHost() {
            const [chrome, setChrome] = React.useState(config.chrome);
            const publish = React.useCallback((next: typeof config.chrome | null) => setChrome(next ?? config.chrome), []);
            const { card } = resolveCustomModalPresentation(chrome, 'phone');
            return <ModalCardFrame {...card} presentation="sheet">
                <Content {...config.props} onClose={() => {}} setChrome={publish} />
            </ModalCardFrame>;
        }
        const modal = await renderScreen(<SheetHost />);
        await act(async () => {});
        const frame = modal.findHostByTestId('personalize-sheet.modal')!;
        const availableHeight = StyleSheet.flatten(frame.props.style).height;
        const sheet = modal.findHostByTestId('personalize-sheet')!;
        expect(sheet).not.toBeNull();
        // Every fixed-height ancestor must fit the canonical modal region. The old
        // opener requests 92% of the viewport even when the modal caps it at 760px.
        let current = sheet.parent;
        while (current && current !== frame) {
            if (typeof current.type === 'string') {
                const height = StyleSheet.flatten(current.props.style)?.height;
                if (typeof height === 'number') expect(height).toBeLessThanOrEqual(availableHeight);
            }
            current = current.parent;
        }
        const body = modal.findHostByTestId('personalize-sheet-config-body')!;
        const primary = modal.findHostByTestId('personalize-sheet-config-primary')!;
        expect(body.findAll(node => node === primary)).toHaveLength(0);
        // The primary stands in the sheet frame's footer, beside the scrolling body, never inside it.
        expect(modal.findHostByTestId('modal-card-footer')!.findAll(node => node === primary)).toHaveLength(1);
    });

    it('keeps an unsaved draft, page, starting style and summary return across both breakpoint directions', async () => {
        vi.stubGlobal('navigator', { userAgent: 'Mobile Android', maxTouchPoints: 1 });
        setReducedMotionPreferenceOverride(true);
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        const screen = await renderScreen(route(false));
        const flow = (): PersonalizeFlow => screen.root.findAllByType(PersonalizeStepBody).at(-1)!.props.flow;
        await act(async () => { flow().setStyle('detail'); flow().open('summary'); });
        await act(async () => { flow().open('tools'); });
        await act(async () => { flow().update({ toolChrome: 'cards' }); });
        for (const width of [390, 1440, 390]) {
            boundary.width = width;
            await act(async () => { screen.update(route(width === 390)); });
            expect(flow()).toMatchObject({ page: 'tools', style: 'detail', draft: { toolChrome: 'cards' } });
            expect(storage.getState().settings.toolViewTimelineChromeMode).toBe(settingsDefaults.toolViewTimelineChromeMode);
        }
        await act(async () => { flow().skip(); });
        expect(flow().page).toBe('summary');
    });

    it('commits the selected Light draft after resizing to phone and back and keeps it through Style', async () => {
        const scope = await admitPersonalizeAccount();
        vi.stubGlobal('navigator', { userAgent: 'Desktop browser', maxTouchPoints: 0 });
        setReducedMotionPreferenceOverride(true);
        storage.setState({ settings: settingsDefaults, localSettings: { ...localSettingsDefaults, themePreference: 'dark' },
            settingsScope: scope, profileScope: scope });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const account = storage.getState().settings;
        const screen = await renderScreen(route(false));
        const flow = (): PersonalizeFlow => screen.root.findByType(PersonalizeStepBody).props.flow;
        await act(async () => { flow().open('look'); });
        await screen.pressByTestIdAsync('personalize-flow-theme:light');
        expect(flow().draft.theme).toBe('light');
        expect(storage.getState().localSettings.themePreference).toBe('dark');
        expect(boundary.setTheme).toHaveBeenLastCalledWith('light');

        for (const width of [390, 1440]) {
            boundary.width = width;
            await screen.update(route(width === 390));
            expect(flow()).toMatchObject({ page: 'look', draft: { theme: 'light' } });
            expect(storage.getState().localSettings.themePreference).toBe('dark');
        }
        await screen.pressByTestIdAsync('personalize-flow-config-primary');
        // The theme commits through the declared settings Action, so the step advances once that write settles.
        await vi.waitFor(() => expect(flow().page).toBe('style'));
        expect(flow()).toMatchObject({ page: 'style', draft: { theme: 'light' } });
        expect(storage.getState().localSettings.themePreference).toBe('light');
        expect(boundary.setTheme).toHaveBeenLastCalledWith('light');
        await screen.pressByTestIdAsync('personalize-flow-config-primary');
        await vi.waitFor(() => expect(flow().page).toBe('conversation'));
        expect(flow()).toMatchObject({ page: 'conversation', draft: { theme: 'light' } });
        expect(storage.getState().localSettings.themePreference).toBe('light');
        expect(boundary.setTheme).toHaveBeenLastCalledWith('light');
        expect(storage.getState().settings).toBe(account);
    });

    it('uses the shell phone layout in a narrow pointer browser, including the Home card entry', async () => {
        boundary.width = 390;
        vi.stubGlobal('navigator', { userAgent: 'Desktop browser', maxTouchPoints: 0 });
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(route(true));
        expect(screen.findByTestId('personalize-sheet-stage')).not.toBeNull();
        expect(screen.findByTestId('personalize-sheet-back')).not.toBeNull();
        expect(screen.findByTestId('personalize-flow-heading')).toBeNull();
        let growsInPlace: boolean | undefined;
        function CardProbe() {
            const item = usePersonalizeSetupItem({ onDismiss: () => {} });
            growsInPlace = Boolean(item?.renderPanel);
            return item?.renderTile({ open: () => { throw new Error('Phone card must not expand inline'); } }) ?? null;
        }
        const card = await renderScreen(<WorkspaceNavigationProvider value={workspace(true)}><CardProbe /></WorkspaceNavigationProvider>);
        expect(growsInPlace).toBe(false);
        await act(async () => { card.pressByTestId('hub-setup.personalize.action'); });
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ phonePresentation: 'sheet', testID: 'personalize-sheet.modal' }),
        }));
    });

    it('explains unsupported browser notifications without offering ineffective controls', async () => {
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(route(false));
        await act(async () => { screen.root.findByType(PersonalizeStepBody).props.flow.open('notifications'); });
        expect(screen.findByTestId('personalize-flow-permission')).not.toBeNull();
        expect(screen.findByTestId('personalize-flow-needs-you')).toBeNull();
        expect(screen.findByTestId('personalize-flow-finished')).toBeNull();
        expect(screen.findByTestId('personalize-flow-preview')).toBeNull();
        expect(screen.findByTestId('personalize-flow-allow')).toBeNull();
    });

    it('keeps notification choices on a supported desktop and asks permission only from Allow', async () => {
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        vi.stubGlobal('navigator', { userAgent: 'Tauri desktop', maxTouchPoints: 0 });
        const secureStorage = createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: secureStorage.invoke });
        const scope = await admitPersonalizeAccount();
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: scope, profileScope: scope });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(route(false));
        await act(async () => { screen.root.findByType(PersonalizeStepBody).props.flow.open('notifications'); });
        expect(screen.findByTestId('personalize-flow-needs-you')).not.toBeNull();
        expect(screen.findByTestId('personalize-flow-preview')).not.toBeNull();
        expect(boundary.requestNotificationPermission).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('personalize-flow-allow');
        await vi.waitFor(() => expect(boundary.notificationGranted).toBe(true));
        expect(screen.findByTestId('personalize-flow-allow')).toBeNull();
    });

    it('preserves a desktop permission observation failure instead of claiming permission was denied', async () => {
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        vi.stubGlobal('navigator', { userAgent: 'Tauri desktop', maxTouchPoints: 0 });
        const secureStorage = createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: secureStorage.invoke });
        boundary.notificationQueryFails = true;
        const scope = await admitPersonalizeAccount();
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: scope, profileScope: scope });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(route(false));
        await act(async () => { screen.root.findByType(PersonalizeStepBody).props.flow.open('notifications'); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('settingsNotifications.pushTroubleshooting.permission.runtimeUnavailableSubtitle'));
        expect(screen.getTextContent()).not.toContain('personalize.notificationsNotAllowed');
        expect(screen.getTextContent()).not.toContain('personalize.notificationsUnsupported');
        expect(screen.findByTestId('personalize-flow-needs-you')).not.toBeNull();
        expect(boundary.requestNotificationPermission).not.toHaveBeenCalled();
        boundary.notificationQueryFails = false;
        await screen.pressByTestIdAsync('personalize-flow-allow');
        await vi.waitFor(() => expect(boundary.notificationGranted).toBe(true));
        expect(screen.getTextContent()).toContain('personalize.notificationsAllowed');
    });

    it('shows Granted after a delayed native permission choice in Personalize', async () => {
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        const platform = Platform.OS;
        Platform.OS = 'ios';
        try {
            const scope = await admitPersonalizeAccount();
            storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
                settingsScope: scope, profileScope: scope });
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            setReducedMotionPreferenceOverride(true);

            const screen = await renderScreen(route(false));
            try {
                await act(async () => { screen.root.findByType(PersonalizeStepBody).props.flow.open('notifications'); });
                await vi.waitFor(() => expect(screen.findByTestId('personalize-flow-allow')).not.toBeNull());
                const answerDelay = PUSH_NOTIFICATION_NATIVE_CALL_TIMEOUT_MS + 1_000;
                requestNativeNotificationPermission.mockImplementationOnce(() => new Promise(resolve => {
                    setTimeout(() => resolve({ status: 'granted', granted: true, canAskAgain: true }), answerDelay);
                }));
                vi.useFakeTimers();
                await screen.pressByTestIdAsync('personalize-flow-allow');
                await vi.waitFor(() => expect(requestNativeNotificationPermission).toHaveBeenCalledOnce());
                await act(async () => { await vi.advanceTimersByTimeAsync(answerDelay); });
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('personalize.notificationsAllowed'));
                expect(screen.findByTestId('personalize-flow-allow')).toBeNull();
            } finally {
                vi.useRealTimers();
                await screen.unmount();
            }
        } finally {
            Platform.OS = platform;
            requestNativeNotificationPermission.mockReset();
        }
    });

    it('settles the review to one step and keeps its footnote outside the transition body', async () => {
        storage.setState({ settings: settingsDefaults, localSettings: localSettingsDefaults,
            settingsScope: { serverId: 'home-a', accountId: 'alice' } });
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(route(false));
        await act(async () => { screen.root.findByType(PersonalizeStepBody).props.flow.open('notifications'); });
        await act(async () => { screen.root.findByType(PersonalizeStepBody).props.flow.open('summary'); });
        expect(screen.root.findAllByType(PersonalizeStepBody)).toHaveLength(1);
        expect(screen.root.findByType(PersonalizeStepBody).props.flow.page).toBe('summary');
        expect(screen.findByTestId('personalize-flow-config-footer')).not.toBeNull();
        expect(screen.findByTestId('personalize-flow-needs-you')).toBeNull();
        expect(screen.findByTestId('personalize-flow-summary-notifications-change')).toBeNull();
        expect(screen.getTextContent()).toContain('personalize.scopeLook');
    });
});
