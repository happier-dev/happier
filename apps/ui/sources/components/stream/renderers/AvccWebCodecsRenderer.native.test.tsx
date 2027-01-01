import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

const bridge = vi.hoisted(() => ({
    messages: [] as string[],
    assetReads: 0,
    failNextAssetRead: false,
}));
vi.mock('react-native-webview', async () => {
    const React = await import('react');
    return { WebView: React.forwardRef((props: object, ref) => {
        React.useImperativeHandle(ref, () => ({ postMessage: (message: string) => bridge.messages.push(message) }), []);
        return React.createElement('WebView', props);
    }) };
});
vi.mock('./webview/bundle.generated', () => ({
    requireStreamWebViewBundleAsset: () => 'stream-webview-test-asset',
    STREAM_WEBVIEW_BUNDLE_BYTES: 32,
}));
vi.mock('expo-asset', () => ({
    Asset: {
        fromModule: (asset: string) => ({
            localUri: `file:///app/assets/${asset}`,
            downloadAsync: async () => {
                bridge.assetReads += 1;
                if (bridge.failNextAssetRead) {
                    bridge.failNextAssetRead = false;
                    throw new Error('stream asset unavailable');
                }
            },
        }),
    },
}));

describe('phone AVCC renderer', () => {
    beforeEach(async () => {
        bridge.messages = [];
        bridge.assetReads = 0;
        bridge.failNextAssetRead = false;
        const { File } = await import('expo-file-system');
        const assetFile = new File('file:///app/assets/stream-webview-test-asset');
        await assetFile.write('window.__streamBundleLoaded = true;');
        const { clearLoadedStreamWebViewSource } = await import('./webview/html');
        clearLoadedStreamWebViewSource();
    });

    it('bridges decoder output and process failure, reloads, and sends no repeated frame batches', async () => {
        const { AvccWebCodecsRenderer } = await import('./AvccWebCodecsRenderer.native');
        const onDecoded = vi.fn();
        const onDiagnostic = vi.fn();
        const onRecoveryRequired = vi.fn();
        const onFailure = vi.fn();
        const chunks = [new Uint8Array([1, 2, 3])];
        const props = { chunks, onDecoded, onDiagnostic, onRecoveryRequired, onFailure, testID: 'phone' };
        const screen = await renderScreen(<AvccWebCodecsRenderer {...props} />);
        const view = () => screen.findByType('WebView');
        const message = (data: unknown) => act(async () => view().props.onMessage({ nativeEvent: { data: JSON.stringify(data) } }));
        expect(bridge.assetReads).toBe(1);
        expect(view().props.source).toMatchObject({
            baseUrl: 'https://localhost',
            html: expect.stringContaining('window.__streamBundleLoaded = true;'),
        });
        expect(bridge.messages).toHaveLength(0);
        await message({ v: 1, type: 'ready', payload: {} });
        expect(bridge.messages.map((value) => JSON.parse(value))).toEqual([{ v: 1, type: 'frames', payload: { chunks: ['AQID'] } }]);
        await act(async () => screen.update(<AvccWebCodecsRenderer {...props} />));
        expect(bridge.messages).toHaveLength(1);
        await act(async () => screen.update(<AvccWebCodecsRenderer {...props} chunks={[new Uint8Array([4])]} />));
        expect(bridge.messages).toHaveLength(2);
        await message({ v: 1, type: 'decoded', payload: {} });
        expect(onDecoded).toHaveBeenCalledOnce();
        await message({ v: 1, type: 'diagnostic', payload: { reasonCode: 'webcodecs_decode_failed' } });
        expect(onDiagnostic).toHaveBeenCalledWith({ reasonCode: 'webcodecs_decode_failed' });
        expect(onFailure).not.toHaveBeenCalled();
        await message({ v: 1, type: 'failure', payload: { reasonCode: 'webcodecs_unavailable' } });
        expect(onFailure).toHaveBeenCalledWith({ reasonCode: 'webcodecs_unavailable' });
        await act(async () => view().props.onContentProcessDidTerminate());
        expect(onDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ reasonCode: 'webcodecs_process_terminated' }));
        expect(onRecoveryRequired).toHaveBeenCalledOnce();
        expect(view()).toBeTruthy();
        expect(bridge.assetReads).toBe(1);
        await act(async () => view().props.onError());
        expect(onFailure).toHaveBeenCalledWith({ reasonCode: 'webcodecs_webview_load_failed' });
        expect(onRecoveryRequired).toHaveBeenCalledOnce();
        await screen.unmount();
        expect(JSON.parse(bridge.messages.at(-1)!)).toEqual({ v: 1, type: 'stop', payload: {} });
    });

    it('reports webcodecs_webview_load_failed on a transient packaged-asset failure and recovers on remount', async () => {
        const { AvccWebCodecsRenderer } = await import('./AvccWebCodecsRenderer.native');
        bridge.failNextAssetRead = true;
        const onDiagnostic = vi.fn();
        const onFailure = vi.fn();
        const first = await renderScreen(
            <AvccWebCodecsRenderer chunks={[new Uint8Array([1])]} onDiagnostic={onDiagnostic} onFailure={onFailure} testID="retry" />,
        );
        expect(first.findAllByType('WebView')).toHaveLength(0);
        expect(onDiagnostic).toHaveBeenCalledWith({ reasonCode: 'webcodecs_webview_load_failed' });
        expect(onFailure).toHaveBeenCalledWith({ reasonCode: 'webcodecs_webview_load_failed' });
        await first.unmount();

        const second = await renderScreen(
            <AvccWebCodecsRenderer chunks={[new Uint8Array([2])]} onDiagnostic={onDiagnostic} onFailure={onFailure} testID="retry" />,
        );
        expect(second.findAllByType('WebView')).toHaveLength(1);
        expect(bridge.assetReads).toBe(2);
        await second.unmount();
    });
});
