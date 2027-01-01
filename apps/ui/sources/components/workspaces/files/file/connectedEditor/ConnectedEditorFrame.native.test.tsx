import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { ConnectedEditorFrame } from './ConnectedEditorFrame.native';

const device = vi.hoisted(() => ({ os: 'android' as 'android' | 'ios' }));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        Platform: { get OS() { return device.os; } },
    });
});
// The native window is outside the React renderer. Exercise its event contract here.
type NativeFrameProps = Readonly<{
    incognito: boolean;
    onError?: (event: unknown) => void;
    onHttpError?: (event: unknown) => void;
    onLoad?: (event: unknown) => void;
    onLoadEnd?: (event: unknown) => void;
}>;
const mountWebView = vi.hoisted(() => vi.fn((_props: NativeFrameProps) => null));
vi.mock('react-native-webview', () => ({ WebView: mountWebView }));

describe('connected editor on a phone', () => {
    it.each(['android', 'ios'] as const)('uses the cookie policy for %s and reports failures and the first page shown', async os => {
        device.os = os;
        const origin = 'https://office.example.test';
        const launch = { editorUrl: `${origin}/edit`, form: { access_token: 'fixture', access_token_ttl: '0', ui_defaults: 'TextSidebar=false' } };
        const onEvent = vi.fn();
        const onShown = vi.fn();
        const screen = await renderScreen(<ConnectedEditorFrame testID="connected-editor-frame" launch={launch} title="Editor" onShown={onShown} onClose={() => {}} onEvent={onEvent} />);
        try {
            const frame = mountWebView.mock.lastCall?.[0];
            expect(frame?.incognito).toBe(os === 'ios');
            const load = { nativeEvent: { url: launch.editorUrl } };
            const failed = { nativeEvent: { ...load.nativeEvent, code: -2, statusCode: 404 } };
            await act(async () => {
                frame?.onLoad?.(load);
                frame?.onLoadEnd?.(load);
            });
            expect(onEvent).not.toHaveBeenCalled();
            expect(onShown).toHaveBeenCalledOnce();

            await act(async () => {
                frame?.onError?.(failed);
                frame?.onLoadEnd?.(failed);
            });
            expect(onEvent).toHaveBeenCalledExactlyOnceWith({ kind: 'failed', origin });
            await act(async () => { frame?.onHttpError?.(failed); });
            expect(onEvent).toHaveBeenNthCalledWith(2, { kind: 'failed', origin });
        } finally {
            await screen.unmount();
        }
    });
});
