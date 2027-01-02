import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { ModalProvider } from '@/modal';

import { ConnectedEditorStageView } from './ConnectedEditorStageView';
import type { ConnectedEditorStage } from './connectedEditorView';

const device = vi.hoisted(() => ({ backHandlers: [] as Array<() => boolean>, webViews: 0, shown: null as (() => void) | null }));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        BackHandler: {
            addEventListener: (_event: string, handler: () => boolean) => {
                device.backHandlers.push(handler);
                return { remove: () => { device.backHandlers = device.backHandlers.filter(other => other !== handler); } };
            },
        },
    });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('@/utils/platform/responsive', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(), useDeviceType: () => 'phone' as const,
}));
// What the phone's bundler takes for this import, over the device's own web view.
vi.mock('./ConnectedEditorFrame', () => import('./ConnectedEditorFrame.native'));
vi.mock('react-native-webview', () => ({
    WebView: function DeviceWebView(props: Readonly<{ testID: string; onLoadEnd: () => void }>) {
        device.shown = props.onLoadEnd;
        React.useEffect(() => { device.webViews += 1; }, []);
        return React.createElement('WebView', { testID: props.testID });
    },
}));

beforeEach(() => { device.backHandlers = []; device.webViews = 0; device.shown = null; });
afterEach(standardCleanup);

const launch = { editorUrl: 'https://office.example.test/edit', form: { access_token: 'fixture', access_token_ttl: '0', ui_defaults: 'TextSidebar=false' } };

/** The file's page on a phone lies below the Session's header and its row of pages. */
function page(stage: ConnectedEditorStage, options: Readonly<{ shown?: boolean; fileName?: string; onLeave?: () => void }> = {}) {
    return <InjectedAuthProvider credentials={null}><ModalProvider>
        <PluginSurfaceFocusEligibilityProvider active={options.shown !== false}>
            <View testID="session-header" />
            <View testID="page-below-header">
                <SurfaceStateSizeProvider size="phone">
                    <ConnectedEditorStageView fileName={options.fileName ?? 'plan.docx'} stage={stage}
                        editor={{ title: 'Office', destination: 'https://office.example.test' }}
                        onClose={() => undefined} onLeave={options.onLeave ?? (() => undefined)} onFrameEvent={() => undefined} />
                </SurfaceStateSizeProvider>
            </View>
        </PluginSurfaceFocusEligibilityProvider>
    </ModalProvider></InjectedAuthProvider>;
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
function around(screen: Screen, testID: string) {
    const found = [];
    for (let node = screen.findByTestId(testID)?.parent ?? null; node; node = node.parent) found.push(node);
    return found;
}

describe('the connected editor on a phone', () => {
    it('takes the whole screen, not the page below the Session header', async () => {
        const screen = await renderScreen(page({ kind: 'open', launch }));
        expect(screen.findByTestId('connected-editor-frame')).not.toBeNull();
        expect(around(screen, 'connected-editor').some(node => node.props.testID === 'page-below-header')).toBe(false);
    });

    it('opens, renames, hides with its page and closes with one and the same web view', async () => {
        const hidden = () => around(screen, 'connected-editor').some(node => node.props.accessibilityElementsHidden === true);
        const screen = await renderScreen(page({ kind: 'opening' }));
        expect(screen.findByTestId('connected-editor-opening')).not.toBeNull();
        await screen.update(page({ kind: 'open', launch }));
        await act(async () => device.shown?.());
        expect(screen.findByTestId('connected-editor-opening')).toBeNull();
        await screen.update(page({ kind: 'open', launch }, { fileName: 'plan-2.docx' }));
        expect(screen.findByTestId('connected-editor-head.title')?.props.children).toBe('plan-2.docx');
        await screen.update(page({ kind: 'open', launch }, { shown: false }));
        expect(hidden()).toBe(true);
        await screen.update(page({ kind: 'open', launch }));
        expect(hidden()).toBe(false);
        expect(device.webViews).toBe(1);
        await screen.update(page({ kind: 'closing' }));
        expect(screen.findByTestId('connected-editor-closing')).not.toBeNull();
    });

    it('draws "Opening" in the phone size its page gives', async () => {
        const screen = await renderScreen(page({ kind: 'opening' }));
        expect(screen.findAll(node => node.props.testID === 'connected-editor-opening' && node.props.size === 'phone').length).toBeGreaterThan(0);
    });

    it('leaves through the newest handler on Android Back', async () => {
        const first = vi.fn();
        const onLeave = vi.fn();
        const screen = await renderScreen(page({ kind: 'open', launch }, { onLeave: first }));
        await screen.update(page({ kind: 'open', launch }, { onLeave }));
        await act(async () => { expect([...device.backHandlers].reverse().some(handler => handler())).toBe(true); });
        expect(onLeave).toHaveBeenCalledOnce();
        expect(first).not.toHaveBeenCalled();
    });
});
