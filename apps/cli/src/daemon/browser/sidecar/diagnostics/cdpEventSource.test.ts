import { describe, expect, it, vi } from 'vitest';

import type { BrowserSidecarCdpEventSubscriber } from '../controlAdapter';
import type { SidecarDiagnosticsEventSourceSubscriber } from './eventSource';
import { mapSidecarCdpDiagnosticEvent } from './mapEvents';
import {
    createSidecarCdpDiagnosticsEventSource,
    translateSidecarCdpNotification,
} from './cdpEventSource';

function captureSubscriber() {
    const events: Array<{ capturedAtMs?: number; event: unknown }> = [];
    const subscriber: SidecarDiagnosticsEventSourceSubscriber = {
        onCdpEvent: (event) => {
            events.push({ capturedAtMs: event.capturedAtMs, event: event.event });
        },
        onUnavailable: vi.fn(),
    };
    return { events, subscriber };
}

type FakePageCommandInput = Readonly<{
    targetId: string;
    sessionId?: string;
    method: string;
    params?: Record<string, unknown>;
}>;

function fakeEventTransport() {
    let listener: BrowserSidecarCdpEventSubscriber | null = null;
    return {
        dispatchPageCommand: vi.fn(async (_input: FakePageCommandInput) => ({})),
        subscribeCdpEvents: vi.fn((next: BrowserSidecarCdpEventSubscriber) => {
            listener = next;
            return () => {
                listener = null;
            };
        }),
        emit: (notification: Parameters<BrowserSidecarCdpEventSubscriber>[0]) => listener?.(notification),
        hasListener: () => listener !== null,
    };
}

describe('translateSidecarCdpNotification', () => {
    it('maps live CDP wire events to the intermediate diagnostics shape, carrying raw fields for downstream redaction', () => {
        expect(translateSidecarCdpNotification({
            method: 'Network.requestWillBeSent',
            params: {
                requestId: 'raw_request_secret',
                request: {
                    url: 'https://example.test/api?ok=1&token=secret',
                    method: 'GET',
                    headers: { Authorization: 'Bearer secret', Accept: 'application/json' },
                },
                type: 'XHR',
            },
        })).toEqual({
            kind: 'network.requestWillBeSent',
            requestId: 'raw_request_secret',
            method: 'GET',
            url: 'https://example.test/api?ok=1&token=secret',
            headers: { Authorization: 'Bearer secret', Accept: 'application/json' },
            resourceType: 'XHR',
        });

        expect(translateSidecarCdpNotification({
            method: 'Network.responseReceived',
            params: {
                requestId: 'raw_request_secret',
                response: { url: 'https://example.test/api', status: 200, mimeType: 'application/json' },
                type: 'XHR',
            },
        })).toMatchObject({ kind: 'network.responseReceived', status: 200, mimeType: 'application/json' });

        expect(translateSidecarCdpNotification({
            method: 'Network.loadingFailed',
            params: { requestId: 'raw_request_secret', errorText: 'net::ERR_FAILED' },
        })).toEqual({
            kind: 'network.loadingFailed',
            requestId: 'raw_request_secret',
            errorText: 'net::ERR_FAILED',
        });

        expect(translateSidecarCdpNotification({
            method: 'Runtime.consoleAPICalled',
            params: { type: 'error', args: [{ type: 'string', value: 'token=secret should not leak' }, { type: 'number', value: 1 }] },
        })).toMatchObject({ kind: 'runtime.consoleEntry', level: 'error', argCount: 2 });

        expect(translateSidecarCdpNotification({
            method: 'Runtime.exceptionThrown',
            params: { exceptionDetails: { text: 'Uncaught TypeError', stackTrace: { callFrames: [] } } },
        })).toMatchObject({ kind: 'runtime.exceptionThrown', message: 'Uncaught TypeError' });

        expect(translateSidecarCdpNotification({
            method: 'Page.frameNavigated',
            params: { frame: { id: 'frame_1', url: 'https://example.test/next' } },
        })).toMatchObject({ kind: 'page.info', url: 'https://example.test/next' });
    });

    it('returns null for unhandled CDP methods and subframe navigations', () => {
        expect(translateSidecarCdpNotification({ method: 'Target.targetInfoChanged', params: {} })).toBeNull();
        expect(translateSidecarCdpNotification({
            method: 'Page.frameNavigated',
            params: { frame: { id: 'sub', parentId: 'frame_1', url: 'https://ads.test/x' } },
        })).toBeNull();
    });
    it('reports the attempted page URL rather than Chromium\'s internal error document', () => {
        expect(translateSidecarCdpNotification({ method: 'Page.frameNavigated', params: { frame: {
            id: 'frame_1', url: 'chrome-error://chromewebdata/', unreachableUrl: 'http://q94-unavailable.invalid/',
        } } })).toMatchObject({ kind: 'page.info', url: 'http://q94-unavailable.invalid/' });
    });
});

describe('createSidecarCdpDiagnosticsEventSource', () => {
    it('publishes storage key inventories through the mapper and refreshes them on page storage changes', async () => {
        const transport = fakeEventTransport();
        let keys = ['owned-marker'];
        transport.dispatchPageCommand.mockImplementation(async input => {
            if (input.method !== 'Runtime.evaluate') return {};
            return input.params?.expression === 'document.title'
                ? { result: { value: 'Owned fixture' } }
                : { result: { value: [
                    { storageType: 'localStorage', keys },
                    { storageType: 'sessionStorage', keys: [] },
                ] } };
        });
        const mapped: ReturnType<typeof mapSidecarCdpDiagnosticEvent>[] = [];
        const subscription = createSidecarCdpDiagnosticsEventSource({ sourceId: 'storage', pageHandle, transport }).start({
            onCdpEvent: input => mapped.push(mapSidecarCdpDiagnosticEvent({ ...input,
                browserSessionId: 'owned-session', viewId: 'owned-view', navigationGeneration: 0,
                capturedAtMs: input.capturedAtMs ?? 1, eventOrdinal: mapped.length,
            })),
            onUnavailable: vi.fn(),
        });
        await vi.waitFor(() => expect(mapped).toContainEqual(expect.objectContaining({ family: 'storage', kind: 'storage.keyInventory',
            data: { storageType: 'localStorage', keyCount: 1, keys: ['owned-marker'], keysTruncated: false } })));
        expect(mapped).toContainEqual(expect.objectContaining({ family: 'storage', data: {
            storageType: 'sessionStorage', keyCount: 0, keys: [], keysTruncated: false,
        } }));
        keys = [];
        transport.emit({ method: 'DOMStorage.domStorageItemRemoved', sessionId: pageHandle.sessionId, params: {} });
        await vi.waitFor(() => expect(mapped).toContainEqual(expect.objectContaining({ family: 'storage', data: {
            storageType: 'localStorage', keyCount: 0, keys: [], keysTruncated: false,
        } })));
        subscription.stop();
        const settled = mapped.length;
        transport.emit({ method: 'DOMStorage.domStorageItemsCleared', sessionId: pageHandle.sessionId, params: {} });
        expect(mapped).toHaveLength(settled);
    });

    it('pushes actual domain readiness and failure even when the console has no messages, and supplies the title', async () => {
        const transport = fakeEventTransport();
        transport.dispatchPageCommand.mockImplementation(async input => {
            if (input.method === 'Network.enable') throw new Error('unsupported domain');
            if (input.method === 'Runtime.evaluate') return { result: { value: 'Example title' } };
            return {};
        });
        const { events, subscriber } = captureSubscriber();
        const unavailable = vi.spyOn(subscriber, 'onUnavailable');
        const subscription = createSidecarCdpDiagnosticsEventSource({ sourceId: 'quiet', pageHandle, transport }).start(subscriber);
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ event: { kind: 'page.info', title: 'Example title' } })));
        expect(events).toContainEqual(expect.objectContaining({ event: { kind: 'diagnostics.available', family: 'console' } }));
        expect(unavailable).toHaveBeenCalledWith(expect.objectContaining({ family: 'network', reason: 'collector_unavailable' }));
        subscription.stop();
    });
    it('preserves primitive console arguments and exception source frames', () => {
        expect(translateSidecarCdpNotification({ method: 'Runtime.consoleAPICalled', params: { type: 'log',
            args: [{ type: 'string', value: '' }, { type: 'number', value: 0 }, { type: 'boolean', value: false },
                { type: 'object', subtype: 'null', value: null }, { type: 'undefined' }] } }))
            .toMatchObject({ text: ' 0 false null undefined', args: ['', 0, false, null, 'undefined'] });
        expect(translateSidecarCdpNotification({ method: 'Runtime.exceptionThrown', params: { exceptionDetails: {
            text: 'Uncaught', exception: { description: 'TypeError: broken' }, url: 'https://example.test/app.js', lineNumber: 3, columnNumber: 1,
            stackTrace: { callFrames: [{ functionName: 'run', url: 'https://example.test/app.js', lineNumber: 3, columnNumber: 1, scriptId: '42' }] },
        } } })).toMatchObject({ message: 'TypeError: broken', source: { url: 'https://example.test/app.js', lineNumber: 3, columnNumber: 1 },
            stackFrames: [{ functionName: 'run', url: 'https://example.test/app.js', lineNumber: 3, columnNumber: 1 }] });
    });
    const pageHandle = { targetId: 'target_1', sessionId: 'cdp_session_1' } as const;

    it('enables CDP diagnostics domains on the bound page session when started', async () => {
        const transport = fakeEventTransport();
        const source = createSidecarCdpDiagnosticsEventSource({
            sourceId: 'src_1',
            pageHandle,
            transport,
        });
        const { subscriber } = captureSubscriber();
        source.start(subscriber);
        await Promise.resolve();
        await Promise.resolve();

        const methods = transport.dispatchPageCommand.mock.calls.map((call) => call[0].method);
        expect(methods).toEqual(expect.arrayContaining(['Network.enable', 'Runtime.enable', 'Page.enable']));
        for (const call of transport.dispatchPageCommand.mock.calls) {
            expect(call[0]).toMatchObject({ targetId: 'target_1', sessionId: 'cdp_session_1' });
        }
    });

    it('translates live CDP notifications for the bound session and emits them to the subscriber', () => {
        const transport = fakeEventTransport();
        const source = createSidecarCdpDiagnosticsEventSource({
            sourceId: 'src_1',
            pageHandle,
            transport,
            now: () => 4_242,
        });
        const { events, subscriber } = captureSubscriber();
        const subscription = source.start(subscriber);

        transport.emit({
            method: 'Network.requestWillBeSent',
            sessionId: 'cdp_session_1',
            params: { requestId: 'r1', request: { url: 'https://example.test/a', method: 'GET' }, type: 'Document' },
        });
        expect(events).toHaveLength(1);
        expect(events[0]).toEqual({ capturedAtMs: 4_242, event: expect.objectContaining({ kind: 'network.requestWillBeSent' }) });

        // A notification scoped to a different CDP page session is ignored (per-view isolation).
        transport.emit({
            method: 'Network.requestWillBeSent',
            sessionId: 'other_session',
            params: { requestId: 'r2', request: { url: 'https://other.test/a', method: 'GET' } },
        });
        expect(events).toHaveLength(1);

        // Unhandled methods do not emit.
        transport.emit({ method: 'Target.targetInfoChanged', sessionId: 'cdp_session_1', params: {} });
        expect(events).toHaveLength(1);

        subscription.stop();
        expect(transport.hasListener()).toBe(false);
        transport.emit({
            method: 'Network.requestWillBeSent',
            sessionId: 'cdp_session_1',
            params: { requestId: 'r3', request: { url: 'https://example.test/b', method: 'GET' } },
        });
        expect(events).toHaveLength(1);
    });

    it('fails closed per event when the live gate reports disabled', () => {
        const transport = fakeEventTransport();
        let enabled = true;
        const source = createSidecarCdpDiagnosticsEventSource({
            sourceId: 'src_1',
            pageHandle,
            transport,
            isEnabled: () => enabled,
        });
        const { events, subscriber } = captureSubscriber();
        source.start(subscriber);

        enabled = false;
        transport.emit({
            method: 'Network.requestWillBeSent',
            sessionId: 'cdp_session_1',
            params: { requestId: 'r1', request: { url: 'https://example.test/a', method: 'GET' } },
        });
        expect(events).toHaveLength(0);

        enabled = true;
        transport.emit({
            method: 'Network.requestWillBeSent',
            sessionId: 'cdp_session_1',
            params: { requestId: 'r2', request: { url: 'https://example.test/b', method: 'GET' } },
        });
        expect(events).toHaveLength(1);
    });

    it('coalesces concurrent DOMStorage bursts into single-flight Runtime.evaluate reads instead of N concurrent commands', async () => {
        const transport = fakeEventTransport();
        let storageEvalCount = 0;
        let pendingResolvers: Array<() => void> = [];
        let currentKeys = ['k0'];
        transport.dispatchPageCommand.mockImplementation(async (input) => {
            if (input.method !== 'Runtime.evaluate') return {};
            if (input.params?.expression === 'document.title') return { result: { value: 'Burst' } };
            storageEvalCount += 1;
            const snapshot = [...currentKeys];
            await new Promise<void>((resolve) => { pendingResolvers.push(resolve); });
            return {
                result: {
                    value: [
                        { storageType: 'localStorage', keys: snapshot },
                        { storageType: 'sessionStorage', keys: [] },
                    ],
                },
            };
        });
        const { events, subscriber } = captureSubscriber();
        const subscription = createSidecarCdpDiagnosticsEventSource({ sourceId: 'burst', pageHandle, transport }).start(subscriber);

        // Wait for initial startup storage Runtime.evaluate to start and settle it.
        await vi.waitFor(() => expect(storageEvalCount).toBe(1));
        pendingResolvers.shift()?.();
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
            event: { kind: 'storage.keyInventory', storageType: 'localStorage', keys: ['k0'] },
        })));

        // Emit a burst of 20 DOMStorage notifications while the first burst read is in flight.
        storageEvalCount = 0;
        currentKeys = ['k0', 'k1'];
        for (let i = 1; i <= 20; i++) {
            currentKeys = ['k0', `k${i}`];
            transport.emit({ method: 'DOMStorage.domStorageItemUpdated', sessionId: pageHandle.sessionId, params: {} });
        }

        // Only 1 Runtime.evaluate should be in flight during the burst (not 20).
        expect(storageEvalCount).toBe(1);
        // Settle the in-flight read -> triggers at most 1 trailing read with the latest keys ['k0', 'k20'].
        pendingResolvers.shift()?.();
        await vi.waitFor(() => expect(storageEvalCount).toBe(2));
        pendingResolvers.shift()?.();
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
            event: { kind: 'storage.keyInventory', storageType: 'localStorage', keys: ['k0', 'k20'] },
        })));
        expect(storageEvalCount).toBe(2);
        subscription.stop();
    });
});
