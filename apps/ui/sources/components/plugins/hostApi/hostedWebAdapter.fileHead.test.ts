import { describe, expect, it } from 'vitest';
import {
    PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1,
    PLUGIN_UI_HOST_API_FILE_HEAD_RANGE_V1,
    PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1,
    type PluginUiHostedFileHeadPressV1,
} from '@happier-dev/protocol/plugins/ui';
import { createPluginHostedWebHostApiBridgeHandler } from './hostedWebAdapter';

describe('hosted web file head bridge', () => {
    it.each([
        [PLUGIN_UI_HOST_API_FILE_HEAD_RANGE_V1, ['setHead', 'onHeadPress']],
        [PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1, ['setHead', 'onHeadPress', 'writeClipboardImage']],
    ] as const)('serves file head presses on %s through the mounted subscription and releases them on disposal', async (apiRange, added) => {
        const identity = { instanceId: 'file', mountNonce: 'file-nonce' };
        const frames: unknown[] = [];
        let press: ((event: PluginUiHostedFileHeadPressV1) => void) | undefined;
        const bridge = createPluginHostedWebHostApiBridgeHandler({
            identity,
            requestIdPrefix: 'file',
            surface: {
                pluginId: 'acme.files', contributionId: 'viewer', surfaceId: 'file',
                placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
            },
            canonicalHostApi: { identity, surface: {}, methods: ['context', 'setHead', 'onHeadPress', 'writeClipboardImage'] },
            postToFrame: envelope => { frames.push(envelope.payload); },
            handleRequest(request, options) {
                if (request.method === 'onHeadPress' && options?.headPressSubscription) {
                    press = options.headPressSubscription.publish;
                    options.headPressSubscription.retain(() => { press = undefined; });
                }
                return null;
            },
        });
        let sequence = 0;
        const send = async (kind: 'ready' | 'hostApi', payload: Parameters<typeof bridge>[0]['payload']) =>
            await bridge({ version: 1, identity, sequence: ++sequence, kind, payload });
        const dispatch = (payload: Record<string, string | number>) =>
            send('hostApi', { wireVersion: 1, identity, ...payload });
        try {
            await send('ready', { ready: true });
            await expect(dispatch({ kind: 'negotiate', apiRange: PLUGIN_UI_HOST_API_HOSTED_BASELINE_RANGE_V1 }))
                .resolves.toMatchObject({ kind: 'result', payload: { methods: ['context', 'watchContext'] } });
            await expect(dispatch({ kind: 'negotiate', apiRange }))
                .resolves.toMatchObject({ kind: 'result', payload: { methods: ['context', 'watchContext', ...added] } });
            await expect(dispatch({ kind: 'subscribe', method: 'onHeadPress', requestId: 'watch', subscriptionId: 'presses' }))
                .resolves.toMatchObject({ kind: 'result', payload: { kind: 'result', method: 'onHeadPress' } });
            if (!press) throw new Error('The bridge did not retain the mounted press subscription');
            const publish = press;
            publish({ press: 'menu', id: 'editor' });
            expect(frames).toContainEqual(expect.objectContaining({
                kind: 'subscription', subscriptionId: 'presses', event: { press: 'menu', id: 'editor' },
            }));
            await dispatch({ kind: 'disposeHostResource', requestId: 'dispose', subscriptionId: 'presses' });
            expect(press).toBeUndefined();
            publish({ press: 'save' });
            expect(frames).not.toContainEqual(expect.objectContaining({ event: { press: 'save' } }));
        } finally {
            bridge.dispose();
        }
    });
});
