import { describe, expect, it } from 'vitest';

import { BrowserAdapterCapabilitiesV1Schema, type BrowserAdapterCapabilitiesV1 } from '@happier-dev/protocol';

import { createBrowserDiagnosticsRoutes } from '../../diagnostics/routes';
import { createBrowserDiagnosticsDaemonStore } from '../../diagnostics/store';
import type { SidecarDiagnosticsEventSource, SidecarDiagnosticsEventSourceSubscriber } from './eventSource';

function cdpSidecarCapabilities(overrides: Record<string, unknown> = {}): BrowserAdapterCapabilitiesV1 {
    return BrowserAdapterCapabilitiesV1Schema.parse({
        adapterKind: 'chromiumSidecar',
        supportedTargetKinds: ['externalUrl'],
        supportedRenderEngines: ['streamedSurface'],
        diagnosticsFidelityByFamily: {
            network: 'cdp',
            console: 'cdp',
            pageError: 'cdp',
            pageInfo: 'cdp',
        },
        contextKinds: ['browserPageReference'],
        inputRouting: 'native',
        ...overrides,
    });
}

function createInMemorySidecarDiagnosticsEventSource(input: Readonly<{
    sourceId: string;
}>): SidecarDiagnosticsEventSource & Readonly<{
    emitCdpEvent(event: Parameters<SidecarDiagnosticsEventSourceSubscriber['onCdpEvent']>[0]): void;
    emitUnavailable(event: Parameters<SidecarDiagnosticsEventSourceSubscriber['onUnavailable']>[0]): void;
    startCount(): number;
    activeSubscriberCount(): number;
}> {
    const subscribers = new Set<SidecarDiagnosticsEventSourceSubscriber>();
    let starts = 0;

    return {
        sourceId: input.sourceId,
        start(subscriber) {
            starts += 1;
            subscribers.add(subscriber);
            let stopped = false;
            return {
                stop() {
                    if (stopped) return;
                    stopped = true;
                    subscribers.delete(subscriber);
                },
            };
        },
        emitCdpEvent(event) {
            for (const subscriber of [...subscribers]) {
                subscriber.onCdpEvent(event);
            }
        },
        emitUnavailable(event) {
            for (const subscriber of [...subscribers]) {
                subscriber.onUnavailable(event);
            }
        },
        startCount() {
            return starts;
        },
        activeSubscriberCount() {
            return subscribers.size;
        },
    };
}

describe('daemon browser sidecar diagnostics event sources', () => {
    it('publishes sidecar CDP source events through the daemon diagnostics route with redacted CDP metadata', async () => {
        const mod = await import('./eventSource');

        expect(mod?.createBrowserSidecarDiagnosticsEventSourceBridge).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarDiagnosticsEventSourceBridge) {
            return;
        }

        const store = createBrowserDiagnosticsDaemonStore({
            machineId: 'machine_1',
            now: () => 9_000,
            maxEventsPerView: 2,
        });
        const routes = createBrowserDiagnosticsRoutes({ store });
        const source = createInMemorySidecarDiagnosticsEventSource({ sourceId: 'fixture_source_1' });
        const bridge = mod.createBrowserSidecarDiagnosticsEventSourceBridge({
            ownerAccountId: 'account_owner',
            store,
            nowMs: () => 9_000,
        });

        const capabilities = cdpSidecarCapabilities();
        const fidelity = capabilities.diagnosticsFidelityByFamily;
        let fidelityReads = 0;
        Object.defineProperty(capabilities, 'diagnosticsFidelityByFamily', {
            get() { fidelityReads += 1; return fidelity; },
        });

        expect(bridge.attachView({
            requesterAccountId: 'account_owner',
            browserSessionId: 'browser_session_1',
            viewId: 'view_1',
            navigationGeneration: 3,
            adapterCapabilities: capabilities,
            source,
            families: ['network', 'console'],
        })).toEqual({
            status: 'attached',
            sourceId: 'fixture_source_1',
        });
        expect(source.startCount()).toBe(1);
        expect(source.activeSubscriberCount()).toBe(1);
        expect(fidelityReads).toBe(2);
        expect(bridge.attachView({ requesterAccountId: 'account_other', browserSessionId: 'browser_session_1',
            viewId: 'view_1', navigationGeneration: 3, adapterCapabilities: capabilities,
            source, families: ['network', 'console'] })).toEqual({ status: 'denied', reason: 'not_owner', sourceStarted: false });
        expect(source.startCount()).toBe(1);

        source.emitCdpEvent({
            capturedAtMs: 1_000,
            event: {
                kind: 'network.requestWillBeSent',
                requestId: 'raw_cdp_request_secret',
                method: 'GET',
                url: 'https://example.test/api?ok=1&token=secret',
                headers: {
                    Authorization: 'Bearer secret',
                    Accept: 'application/json',
                },
            },
        });
        source.emitCdpEvent({
            capturedAtMs: 1_001,
            event: {
                kind: 'runtime.consoleEntry',
                level: 'error',
                text: 'token=secret should not leave the daemon',
                argCount: 1,
            },
        });

        const snapshot = await routes.getSnapshot();
        expect(fidelityReads).toBe(2);
        expect(snapshot.events).toHaveLength(2);
        expect(snapshot.events.map((event) => [event.kind, event.fidelity, event.trusted])).toEqual([
            ['network.requestStarted', 'cdp', true],
            ['console.entry', 'cdp', true],
        ]);
        expect(snapshot.events[0]?.data).toMatchObject({
            method: 'GET',
            url: {
                origin: 'https://example.test',
                path: '/api',
                queryKeys: ['ok'],
            },
            headers: {
                accept: 'application/json',
            },
        });
        expect(JSON.stringify(snapshot)).not.toContain('raw_cdp_request_secret');
        expect(JSON.stringify(snapshot)).not.toContain('Bearer secret');
        // B2: retain the person's console text; agent output crosses the destination classifier.
        const { redactBrowserDiagnosticsSnapshotForViewer } = await import('../../diagnostics/snapshotEgress');
        expect(snapshot.events.find(event => event.family === 'console')?.data.text).toBe('token=secret should not leave the daemon');
        expect(JSON.stringify(redactBrowserDiagnosticsSnapshotForViewer(snapshot, 'agent'))).not.toContain('token=secret');
    });

    it('keeps source publication bounded by the daemon store', async () => {
        const mod = await import('./eventSource');

        expect(mod?.createBrowserSidecarDiagnosticsEventSourceBridge).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarDiagnosticsEventSourceBridge) {
            return;
        }

        const store = createBrowserDiagnosticsDaemonStore({
            machineId: 'machine_1',
            now: () => 9_000,
            maxEventsPerView: 2,
        });
        const source = createInMemorySidecarDiagnosticsEventSource({ sourceId: 'fixture_source_2' });
        const bridge = mod.createBrowserSidecarDiagnosticsEventSourceBridge({
            ownerAccountId: 'account_owner',
            store,
            nowMs: () => 9_000,
        });
        bridge.attachView({
            requesterAccountId: 'account_owner',
            browserSessionId: 'browser_session_1',
            viewId: 'view_1',
            navigationGeneration: 1,
            adapterCapabilities: cdpSidecarCapabilities(),
            source,
            families: ['network'],
        });

        for (const index of [1, 2, 3]) {
            source.emitCdpEvent({
                capturedAtMs: 1_000 + index,
                event: {
                    kind: 'network.requestWillBeSent',
                    requestId: `request_${index}`,
                    method: 'GET',
                    url: `https://example.test/${index}.js`,
                },
            });
        }

        expect(store.getSnapshot().events.map(event => event.data.url)).toEqual([
            expect.objectContaining({ path: '/2.js' }), expect.objectContaining({ path: '/3.js' }),
        ]);
    });

    it('cleans up active source subscriptions and daemon snapshots on view and session close', async () => {
        const mod = await import('./eventSource');

        expect(mod?.createBrowserSidecarDiagnosticsEventSourceBridge).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarDiagnosticsEventSourceBridge) {
            return;
        }

        const store = createBrowserDiagnosticsDaemonStore({
            machineId: 'machine_1',
            now: () => 9_000,
        });
        const sourceOne = createInMemorySidecarDiagnosticsEventSource({ sourceId: 'fixture_source_view_1' });
        const sourceTwo = createInMemorySidecarDiagnosticsEventSource({ sourceId: 'fixture_source_view_2' });
        const bridge = mod.createBrowserSidecarDiagnosticsEventSourceBridge({
            ownerAccountId: 'account_owner',
            store,
            nowMs: () => 9_000,
        });
        const attach = (source: ReturnType<typeof createInMemorySidecarDiagnosticsEventSource>, viewId: string) => bridge.attachView({
            requesterAccountId: 'account_owner',
            browserSessionId: 'browser_session_1',
            viewId,
            navigationGeneration: 1,
            adapterCapabilities: cdpSidecarCapabilities(),
            source,
            families: ['pageInfo'],
        });
        attach(sourceOne, 'view_1');
        attach(sourceTwo, 'view_2');
        sourceOne.emitCdpEvent({ capturedAtMs: 1_000, event: { kind: 'page.info', title: 'View one' } });
        sourceTwo.emitCdpEvent({ capturedAtMs: 1_001, event: { kind: 'page.info', title: 'View two' } });

        bridge.closeView({ browserSessionId: 'browser_session_1', viewId: 'view_1' });

        expect(sourceOne.activeSubscriberCount()).toBe(0);
        expect(sourceTwo.activeSubscriberCount()).toBe(1);
        expect(store.getSnapshot().events.map((event) => event.viewId)).toEqual(['view_2']);

        sourceOne.emitCdpEvent({ capturedAtMs: 1_002, event: { kind: 'page.info', title: 'Detached view' } });
        expect(store.getSnapshot().events.map((event) => event.viewId)).toEqual(['view_2']);

        bridge.closeSession({ browserSessionId: 'browser_session_1' });

        expect(sourceTwo.activeSubscriberCount()).toBe(0);
        expect(store.getSnapshot().events).toEqual([]);
    });

    it('fails closed without starting sources when the adapter does not support CDP diagnostics', async () => {
        const mod = await import('./eventSource');

        expect(mod?.createBrowserSidecarDiagnosticsEventSourceBridge).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarDiagnosticsEventSourceBridge) {
            return;
        }

        const store = createBrowserDiagnosticsDaemonStore({
            machineId: 'machine_1',
            now: () => 9_000,
        });
        const source = createInMemorySidecarDiagnosticsEventSource({ sourceId: 'fixture_source_unsupported' });
        const bridge = mod.createBrowserSidecarDiagnosticsEventSourceBridge({
            ownerAccountId: 'account_owner',
            store,
            nowMs: () => 9_000,
        });

        expect(bridge.attachView({
            requesterAccountId: 'account_owner',
            browserSessionId: 'browser_session_1',
            viewId: 'view_1',
            navigationGeneration: 1,
            adapterCapabilities: cdpSidecarCapabilities({
                adapterKind: 'localPreview',
                diagnosticsFidelityByFamily: {
                    network: 'injectedPage',
                },
            }),
            source,
            families: ['network'],
        })).toEqual({
            status: 'unsupported',
            reason: 'unsupported_fidelity',
            sourceStarted: false,
        });

        expect(source.startCount()).toBe(0);
        expect(store.getSnapshot().events).toEqual([
            expect.objectContaining({
                viewId: 'view_1',
                family: 'network',
                kind: 'diagnostics.unavailable',
                fidelity: 'unavailable',
                unavailableReason: 'unsupported_fidelity',
            }),
        ]);
    });
});
