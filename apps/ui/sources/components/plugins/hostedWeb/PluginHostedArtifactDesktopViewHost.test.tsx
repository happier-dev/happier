import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { JSDOM } from 'jsdom';

import { renderScreen } from '@/dev/testkit';

const invokeDesktopHost = vi.hoisted(() => vi.fn());
const listenDesktopHostEvent = vi.hoisted(() => vi.fn());

vi.mock('@/utils/platform/desktopHost', async () => {
    const actual = await vi.importActual<typeof import('@/utils/platform/desktopHost')>('@/utils/platform/desktopHost');
    return {
        ...actual,
        invokeDesktopHost: (command: string, args?: Record<string, unknown>) => invokeDesktopHost(command, args),
        listenDesktopHostEvent: (event: string, handler: (payload: unknown) => void) => listenDesktopHostEvent(event, handler),
    };
});

const frameOrigin = `happier-hosted-artifact://hpa_${'a'.repeat(64)}`;

function bootstrapMessage() {
    return {
        version: 1,
        direction: 'hostToFrame',
        identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
        sequence: 1,
        origin: frameOrigin,
        kind: 'bootstrap',
        payload: {
            apiVersion: '1.0.0',
            wireVersion: 1,
            identity: {
                instanceId: 'instance-1',
                mountNonce: 'nonce-1',
            },
        },
    } as const;
}

function readyMessage() {
    return {
        version: 1,
        identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
        sequence: 1,
        kind: 'ready',
        payload: null,
    } as const;
}

function readyResponse() {
    return {
        version: 1,
        identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
        sequence: 2,
        requestSequence: 1,
        kind: 'ack',
        payload: null,
    } as const;
}

describe('PluginHostedArtifactDesktopViewHost', () => {
    afterEach(() => {
        invokeDesktopHost.mockReset();
        listenDesktopHostEvent.mockReset();
    });

    it.each([
        ['refuses', () => Promise.resolve({ kind: 'unavailable', code: 'desktop_hosted_artifact_registration_unavailable' }), 'desktop_hosted_artifact_registration_unavailable'],
        ['rejects', () => Promise.reject(new Error('Bridge command failed')), 'desktop_hosted_artifact_view_unavailable'],
    ] as const)('reports a typed load failure when native open %s', async (_outcome, open, code) => {
        listenDesktopHostEvent.mockResolvedValue(() => {});
        invokeDesktopHost.mockImplementation(async (command: string) => {
            if (command === 'desktop_hosted_artifact_open_view') return open();
            return { kind: 'ok' };
        });
        const onNativeArtifactLoadError = vi.fn();
        const onNativeArtifactUnavailable = vi.fn();
        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const screen = await renderScreen(<PluginHostedArtifactDesktopViewHost
            title="Preview"
            artifact={{ artifactHandleToken: 'hpat_test_token', initialPathAndQuery: '/' }}
            onNativeArtifactLoadError={onNativeArtifactLoadError}
            onNativeArtifactUnavailable={onNativeArtifactUnavailable}
            testID="plugin-hosted-web-frame"
        />);
        try {
            expect(onNativeArtifactLoadError).toHaveBeenCalledExactlyOnceWith({ nativeEvent: { code } });
            expect(onNativeArtifactUnavailable).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it('opens one token-bound child and relays only strict host and exact-frame bridge messages', async () => {
        let nativeEventHandler: ((payload: unknown) => void) | undefined;
        let sendHostMessage: ((message: unknown) => void) | undefined;
        const onMessage = vi.fn((_envelope: unknown, _receipt: Readonly<{ consumeTransientActivation(): boolean }>) => readyResponse());
        const unlisten = vi.fn();
        listenDesktopHostEvent.mockImplementation(async (event: string, handler: (payload: unknown) => void) => {
            expect(event).toBe('desktop-hosted-artifact-event');
            nativeEventHandler = handler;
            return unlisten;
        });
        invokeDesktopHost.mockImplementation(async (command: string) => {
            if (command === 'desktop_hosted_artifact_open_view') return { kind: 'opened' };
            return { kind: 'ok' };
        });

        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const { tree } = await renderScreen(<PluginHostedArtifactDesktopViewHost
            title="Plugin preview"
            artifact={{
                artifactHandleToken: 'hpat_test_token',
                initialPathAndQuery: '/?happierBridgeNonce=nonce-1',
            }}
            bridge={{
                expectedOrigin: frameOrigin,
                identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                allowedMessageKinds: new Set(['ready']),
                attachHostMessages: (send) => {
                    sendHostMessage = send;
                    return () => {};
                },
                onMessage,
            }}
            testID="plugin-hosted-web-frame"
        />);

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });

        const openCall = invokeDesktopHost.mock.calls.find(([command]) => command === 'desktop_hosted_artifact_open_view');
        expect(openCall).toMatchObject([
            'desktop_hosted_artifact_open_view',
            {
                request: {
                    viewId: expect.stringMatching(/^hpa_view_[a-f0-9]{32}$/),
                    token: 'hpat_test_token',
                    title: 'Plugin preview',
                    initialPathAndQuery: '/?happierBridgeNonce=nonce-1',
                },
            },
        ]);
        const viewId = (openCall?.[1] as { request: { viewId: string } }).request.viewId;

        sendHostMessage?.(bootstrapMessage());
        sendHostMessage?.({ kind: 'bootstrap', unexpected: true });
        await act(async () => {
            await Promise.resolve();
        });
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_post_message', {
            request: {
                viewId,
                token: 'hpat_test_token',
                message: bootstrapMessage(),
            },
        });

        nativeEventHandler?.({
            viewId,
            kind: 'message',
            message: JSON.stringify(readyMessage()),
        });
        nativeEventHandler?.({
            viewId: 'hpa_view_other',
            kind: 'message',
            message: JSON.stringify(readyMessage()),
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(onMessage).toHaveBeenCalledTimes(1);
        expect(onMessage).toHaveBeenCalledWith(
            expect.objectContaining({ kind: 'ready' }),
            expect.objectContaining({ consumeTransientActivation: expect.any(Function) }),
        );
        const receipt = onMessage.mock.calls[0]?.[1];
        expect(receipt?.consumeTransientActivation()).toBe(false);
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_post_message', {
            request: {
                viewId,
                token: 'hpat_test_token',
                message: readyResponse(),
            },
        });

        await act(async () => {
            tree.unmount();
        });
        expect(unlisten).toHaveBeenCalledTimes(1);
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_close_view', {
            request: {
                viewId,
                token: 'hpat_test_token',
            },
        });
    });

    it('moves a visible desktop child once per frame when its ancestor scrolls', async () => {
        const { window } = new JSDOM('<div id="board"><div id="slot"></div></div><div id="other"></div>');
        const board = window.document.getElementById('board')!;
        const slot = window.document.getElementById('slot')!;
        const other = window.document.getElementById('other')!;
        let y = 60;
        const readBounds = vi.spyOn(slot, 'getBoundingClientRect')
            .mockImplementation(() => window.DOMRect.fromRect({ x: 10, y, width: 300, height: 200 }));
        const frames = new Map<number, FrameRequestCallback>();
        let frameId = 0;
        listenDesktopHostEvent.mockResolvedValue(() => {});
        invokeDesktopHost.mockImplementation(async (command: string) => (
            command === 'desktop_hosted_artifact_open_view' ? { kind: 'opened' } : { kind: 'ok' }
        ));
        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const screen = await renderScreen(<></>);
        vi.stubGlobal('window', window);
        vi.stubGlobal('document', window.document);
        vi.stubGlobal('Node', window.Node);
        vi.stubGlobal('addEventListener', window.addEventListener.bind(window));
        vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window));
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            frames.set(++frameId, callback);
            return frameId;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
        const flushFrame = () => {
            const callbacks = Array.from(frames.values());
            frames.clear();
            for (const callback of callbacks) callback(0);
        };
        try {
            // The test renderer supplies the browser's real layout node for the wrapping view.
            const view = await renderScreen(<PluginHostedArtifactDesktopViewHost
                title="Preview"
                artifact={{ artifactHandleToken: 'hpat_test_token', initialPathAndQuery: '/' }}
                nativeArtifactLoadState="ready"
                testID="plugin-hosted-web-frame"
            />, {
                flushOptions: { frames: 0 },
                createNodeMock: (node) => (node.props as Readonly<{ testID?: string }>).testID === 'plugin-hosted-web-frame'
                    ? slot
                    : {},
            });
            try {
                await act(async () => flushFrame());
                const moves = () => invokeDesktopHost.mock.calls.filter(([command]) =>
                    command === 'desktop_hosted_artifact_set_bounds');
                expect(moves()).toEqual([[
                    'desktop_hosted_artifact_set_bounds',
                    { request: expect.objectContaining({ bounds: { x: 10, y: 60, width: 300, height: 200 }, visible: true }) },
                ]]);

                y = 35;
                await act(async () => {
                    board.dispatchEvent(new window.Event('scroll'));
                    board.dispatchEvent(new window.Event('scroll'));
                    flushFrame();
                });
                expect(moves()).toHaveLength(2);
                expect(moves()[1]?.[1]).toMatchObject({
                    request: { bounds: { x: 10, y: 35, width: 300, height: 200 }, visible: true },
                });
                expect(readBounds).toHaveBeenCalledTimes(2);

                await act(async () => {
                    other.dispatchEvent(new window.Event('scroll'));
                    flushFrame();
                });
                expect(readBounds).toHaveBeenCalledTimes(2);
                await act(async () => {
                    board.dispatchEvent(new window.Event('scroll'));
                    flushFrame();
                });
                expect(moves()).toHaveLength(2);
            } finally {
                await view.unmount();
            }
        } finally {
            vi.unstubAllGlobals();
            window.close();
            await screen.unmount();
        }
    });

    it('keeps the native child mounted but hides it when presentation becomes ineligible', async () => {
        listenDesktopHostEvent.mockResolvedValue(() => {});
        invokeDesktopHost.mockImplementation(async (command: string) => (
            command === 'desktop_hosted_artifact_open_view' ? { kind: 'opened' } : { kind: 'ok' }
        ));
        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const element = (presentationEligible: boolean) => (
            <PluginHostedArtifactDesktopViewHost
                title="Plugin preview"
                artifact={{ artifactHandleToken: 'hpat_test_token', initialPathAndQuery: '/' }}
                nativeArtifactLoadState="ready"
                presentationEligible={presentationEligible}
                testID="plugin-hosted-web-frame"
            />
        );
        const screen = await renderScreen(element(true), {
            flushOptions: { frames: 1 },
            createNodeMock: (node) => (node.props as Readonly<{ testID?: string }>).testID === 'plugin-hosted-web-frame'
                ? { getBoundingClientRect: () => ({ x: 10, y: 20, width: 300, height: 200 }) }
                : {},
        });

        await act(async () => {
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_set_bounds', {
            request: expect.objectContaining({ visible: true }),
        });

        await screen.update(element(false));
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(invokeDesktopHost).toHaveBeenLastCalledWith('desktop_hosted_artifact_set_bounds', {
            request: expect.objectContaining({ visible: false }),
        });
        expect(invokeDesktopHost.mock.calls.filter(([command]) => command === 'desktop_hosted_artifact_open_view'))
            .toHaveLength(1);

        await screen.unmount();
    });

    it.each([
        ['a rejected bounds update', () => Promise.reject(new Error('native child disappeared'))],
        ['a resolved unavailable bounds update', () => Promise.resolve({
            kind: 'unavailable',
            code: 'desktop_hosted_artifact_view_unavailable',
        })],
    ] as const)('retires the bridge through the existing load-error owner after %s', async (_label, boundsResult) => {
        const onNativeArtifactLoadError = vi.fn();
        listenDesktopHostEvent.mockResolvedValue(() => {});
        invokeDesktopHost.mockImplementation((command: string) => {
            if (command === 'desktop_hosted_artifact_open_view') return Promise.resolve({ kind: 'opened' });
            if (command === 'desktop_hosted_artifact_set_bounds') return boundsResult();
            return Promise.resolve({ kind: 'ok' });
        });

        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const screen = await renderScreen(<PluginHostedArtifactDesktopViewHost
            title="Plugin preview"
            artifact={{ artifactHandleToken: 'hpat_test_token', initialPathAndQuery: '/' }}
            nativeArtifactLoadState="ready"
            onNativeArtifactLoadError={onNativeArtifactLoadError}
            testID="plugin-hosted-web-frame"
        />, {
            flushOptions: { frames: 1 },
            createNodeMock: (node) => (node.props as Readonly<{ testID?: string }>).testID === 'plugin-hosted-web-frame'
                ? { getBoundingClientRect: () => ({ x: 10, y: 20, width: 300, height: 200 }) }
                : {},
        });

        await act(async () => {
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 0));
            await Promise.resolve();
        });

        expect(onNativeArtifactLoadError).toHaveBeenCalledExactlyOnceWith({
            nativeEvent: {
                code: 'desktop_hosted_artifact_view_unavailable',
            },
        });

        await screen.update(<PluginHostedArtifactDesktopViewHost
            title="Plugin preview"
            artifact={{ artifactHandleToken: 'hpat_test_token', initialPathAndQuery: '/' }}
            nativeArtifactLoadState="ready"
            presentationEligible={false}
            onNativeArtifactLoadError={onNativeArtifactLoadError}
            testID="plugin-hosted-web-frame"
        />);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(invokeDesktopHost.mock.calls.filter(([command]) => command === 'desktop_hosted_artifact_set_bounds'))
            .toHaveLength(1);

        await screen.unmount();
    });

    it.each([
        ['a rejected native delivery', () => Promise.reject(new Error('native child disappeared'))],
        ['a resolved unavailable native delivery', () => Promise.resolve({
            kind: 'unavailable',
            code: 'desktop_hosted_artifact_view_unavailable',
        })],
    ] as const)('retires the bridge through the existing load-error owner after %s', async (_label, deliveryResult) => {
        let sendHostMessage: ((message: unknown) => void) | undefined;
        const onNativeArtifactLoadError = vi.fn();
        listenDesktopHostEvent.mockResolvedValue(() => {});
        invokeDesktopHost.mockImplementation((command: string) => {
            if (command === 'desktop_hosted_artifact_open_view') return Promise.resolve({ kind: 'opened' });
            if (command === 'desktop_hosted_artifact_post_message') return deliveryResult();
            return Promise.resolve({ kind: 'ok' });
        });

        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const { tree } = await renderScreen(<PluginHostedArtifactDesktopViewHost
            title="Plugin preview"
            artifact={{
                artifactHandleToken: 'hpat_test_token',
                initialPathAndQuery: '/?happierBridgeNonce=nonce-1',
            }}
            bridge={{
                expectedOrigin: frameOrigin,
                identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                allowedMessageKinds: new Set(['ready']),
                attachHostMessages: (send) => {
                    sendHostMessage = send;
                    return () => {};
                },
                onMessage: () => readyResponse(),
            }}
            onNativeArtifactLoadError={onNativeArtifactLoadError}
            testID="plugin-hosted-web-frame"
        />);

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });

        sendHostMessage?.(bootstrapMessage());
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(onNativeArtifactLoadError).toHaveBeenCalledExactlyOnceWith({
            nativeEvent: {
                code: 'desktop_hosted_artifact_view_unavailable',
            },
        });

        sendHostMessage?.(bootstrapMessage());
        await act(async () => {
            await Promise.resolve();
        });
        expect(invokeDesktopHost.mock.calls.filter(([command]) => command === 'desktop_hosted_artifact_post_message'))
            .toHaveLength(1);

        await act(async () => {
            tree.unmount();
        });
    });

    it('flushes strict host envelopes emitted by an early ready only after the child acknowledges open', async () => {
        let nativeEventHandler: ((payload: unknown) => void) | undefined;
        let sendHostMessage: ((message: unknown) => void) | undefined;
        let acknowledgeOpen: ((result: unknown) => void) | undefined;
        listenDesktopHostEvent.mockImplementation(async (_event: string, handler: (payload: unknown) => void) => {
            nativeEventHandler = handler;
            return () => {};
        });
        invokeDesktopHost.mockImplementation((command: string) => {
            if (command === 'desktop_hosted_artifact_open_view') {
                return new Promise((resolve) => {
                    acknowledgeOpen = resolve;
                });
            }
            return Promise.resolve({ kind: 'ok' });
        });
        const onMessage = vi.fn(() => {
            sendHostMessage?.(bootstrapMessage());
            return readyResponse();
        });

        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const { tree } = await renderScreen(<PluginHostedArtifactDesktopViewHost
            title="Plugin preview"
            artifact={{
                artifactHandleToken: 'hpat_test_token',
                initialPathAndQuery: '/?happierBridgeNonce=nonce-1',
            }}
            bridge={{
                expectedOrigin: frameOrigin,
                identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                allowedMessageKinds: new Set(['ready']),
                attachHostMessages: (send) => {
                    sendHostMessage = send;
                    return () => {};
                },
                onMessage,
            }}
            testID="plugin-hosted-web-frame"
        />);

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        const openCall = invokeDesktopHost.mock.calls.find(([command]) => command === 'desktop_hosted_artifact_open_view');
        const viewId = (openCall?.[1] as { request: { viewId: string } }).request.viewId;

        nativeEventHandler?.({
            viewId,
            kind: 'message',
            message: JSON.stringify(readyMessage()),
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(invokeDesktopHost.mock.calls.filter(([command]) => command === 'desktop_hosted_artifact_post_message'))
            .toHaveLength(0);

        await act(async () => {
            acknowledgeOpen?.({ kind: 'opened' });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_post_message', {
            request: {
                viewId,
                token: 'hpat_test_token',
                message: bootstrapMessage(),
            },
        });
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_post_message', {
            request: {
                viewId,
                token: 'hpat_test_token',
                message: readyResponse(),
            },
        });

        await act(async () => {
            tree.unmount();
        });
    });

    it('closes the exact child when it acknowledges after the Artifact host has unmounted', async () => {
        let acknowledgeOpen: ((result: unknown) => void) | undefined;
        const unlisten = vi.fn();
        listenDesktopHostEvent.mockResolvedValue(unlisten);
        invokeDesktopHost.mockImplementation((command: string) => {
            if (command === 'desktop_hosted_artifact_open_view') {
                return new Promise((resolve) => {
                    acknowledgeOpen = resolve;
                });
            }
            return Promise.resolve({ kind: 'ok' });
        });

        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const { tree } = await renderScreen(<PluginHostedArtifactDesktopViewHost
            title="Plugin preview"
            artifact={{
                artifactHandleToken: 'hpat_test_token',
                initialPathAndQuery: '/?happierBridgeNonce=nonce-1',
            }}
            testID="plugin-hosted-web-frame"
        />);

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        const openCall = invokeDesktopHost.mock.calls.find(([command]) => command === 'desktop_hosted_artifact_open_view');
        const viewId = (openCall?.[1] as { request: { viewId: string } }).request.viewId;

        await act(async () => {
            tree.unmount();
        });
        expect(unlisten).toHaveBeenCalledTimes(1);
        expect(invokeDesktopHost.mock.calls.filter(([command]) => command === 'desktop_hosted_artifact_close_view'))
            .toHaveLength(0);

        await act(async () => {
            acknowledgeOpen?.({ kind: 'opened' });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_close_view', {
            request: {
                viewId,
                token: 'hpat_test_token',
            },
        });
    });

    it('forwards factual desktop history and executes a host-owned go-back command', async () => {
        let nativeEventHandler: ((payload: unknown) => void) | undefined;
        const onNativeArtifactHistoryStateChange = vi.fn();
        const onNativeArtifactGoBackResult = vi.fn();
        listenDesktopHostEvent.mockImplementation(async (_event: string, handler: (payload: unknown) => void) => {
            nativeEventHandler = handler;
            return () => {};
        });
        invokeDesktopHost.mockImplementation(async (command: string) => {
            if (command === 'desktop_hosted_artifact_open_view') return { kind: 'opened' };
            if (command === 'desktop_hosted_artifact_go_back') return { kind: 'handled', handled: true };
            return { kind: 'ok' };
        });

        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const { tree } = await renderScreen(<PluginHostedArtifactDesktopViewHost
            title="Plugin preview"
            artifact={{
                artifactHandleToken: 'hpat_test_token',
                initialPathAndQuery: '/',
            }}
            navigationCommand={{ commandId: 'desktop-history-back-1', kind: 'goBack' }}
            onNativeArtifactHistoryStateChange={onNativeArtifactHistoryStateChange}
            onNativeArtifactGoBackResult={onNativeArtifactGoBackResult}
            testID="plugin-hosted-web-frame"
        />);

        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        const openCall = invokeDesktopHost.mock.calls.find(([command]) => command === 'desktop_hosted_artifact_open_view');
        const viewId = (openCall?.[1] as { request: { viewId: string } }).request.viewId;

        await act(async () => {
            nativeEventHandler?.({ viewId, kind: 'historyState', canGoBack: true });
            await Promise.resolve();
        });

        expect(onNativeArtifactHistoryStateChange).toHaveBeenCalledExactlyOnceWith(true);
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_go_back', {
            request: {
                viewId,
                token: 'hpat_test_token',
            },
        });
        expect(onNativeArtifactGoBackResult).toHaveBeenCalledExactlyOnceWith(true);

        await act(async () => {
            tree.unmount();
        });
    });

    it('uses a fresh native view identity when the localized title changes', async () => {
        invokeDesktopHost.mockImplementation(async (command: string) => (
            command === 'desktop_hosted_artifact_open_view' ? { kind: 'opened' } : { kind: 'ok' }
        ));
        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const element = (title: string) => <PluginHostedArtifactDesktopViewHost
            title={title}
            artifact={{ artifactHandleToken: 'hpat_test_token', initialPathAndQuery: '/' }}
            testID="plugin-hosted-web-frame"
        />;
        const { tree } = await renderScreen(element('Plugin preview'));
        await act(async () => { await Promise.resolve(); });
        const firstOpen = invokeDesktopHost.mock.calls.find(([command]) => command === 'desktop_hosted_artifact_open_view');
        const firstViewId = (firstOpen?.[1] as { request: { viewId: string } }).request.viewId;

        await act(async () => {
            tree.update(element('Aperçu du plugin'));
            await Promise.resolve();
            await Promise.resolve();
        });
        const openCalls = invokeDesktopHost.mock.calls.filter(([command]) => command === 'desktop_hosted_artifact_open_view');
        const replacement = openCalls.at(-1)?.[1] as { request: { viewId: string; title: string } };
        expect(replacement.request).toMatchObject({ title: 'Aperçu du plugin' });
        expect(replacement.request.viewId).not.toBe(firstViewId);
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_close_view', {
            request: { viewId: firstViewId, token: 'hpat_test_token' },
        });

        await act(async () => { tree.unmount(); });
    });

    it('keeps the replacement active when the preceding title opens late', async () => {
        let resolveFirstOpen: ((value: unknown) => void) | undefined;
        invokeDesktopHost.mockImplementation(async (command: string, payload?: unknown) => {
            if (command === 'desktop_hosted_artifact_open_view') {
                const title = (payload as { request: { title: string } }).request.title;
                if (title === 'Plugin preview') {
                    return await new Promise((resolve) => { resolveFirstOpen = resolve; });
                }
                return { kind: 'opened' };
            }
            if (command === 'desktop_hosted_artifact_go_back') return { kind: 'handled', handled: true };
            return { kind: 'ok' };
        });
        const onNativeArtifactGoBackResult = vi.fn();
        const { PluginHostedArtifactDesktopViewHost } = await import('./PluginHostedArtifactDesktopViewHost');
        const element = (title: string, goBack = false) => <PluginHostedArtifactDesktopViewHost
            title={title}
            artifact={{ artifactHandleToken: 'hpat_test_token', initialPathAndQuery: '/' }}
            navigationCommand={goBack ? { commandId: 'replacement-back', kind: 'goBack' } : undefined}
            onNativeArtifactGoBackResult={onNativeArtifactGoBackResult}
            testID="plugin-hosted-web-frame"
        />;
        const { tree } = await renderScreen(element('Plugin preview'));
        await act(async () => { await Promise.resolve(); });
        const firstOpen = invokeDesktopHost.mock.calls.find(([command]) => command === 'desktop_hosted_artifact_open_view');
        const firstViewId = (firstOpen?.[1] as { request: { viewId: string } }).request.viewId;

        await act(async () => {
            tree.update(element('Aperçu du plugin'));
            await Promise.resolve();
            await Promise.resolve();
        });
        const openCalls = invokeDesktopHost.mock.calls.filter(([command]) => command === 'desktop_hosted_artifact_open_view');
        const replacementViewId = (openCalls.at(-1)?.[1] as { request: { viewId: string } }).request.viewId;
        expect(replacementViewId).not.toBe(firstViewId);

        await act(async () => {
            resolveFirstOpen?.({ kind: 'opened' });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_close_view', {
            request: { viewId: firstViewId, token: 'hpat_test_token' },
        });

        await act(async () => {
            tree.update(element('Aperçu du plugin', true));
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(invokeDesktopHost).toHaveBeenCalledWith('desktop_hosted_artifact_go_back', {
            request: { viewId: replacementViewId, token: 'hpat_test_token' },
        });
        expect(onNativeArtifactGoBackResult).toHaveBeenCalledExactlyOnceWith(true);

        await act(async () => { tree.unmount(); });
    });
});
