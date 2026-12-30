import { BrowserEventV1Schema, type BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import { describe, expect, it, vi } from 'vitest';
import { createSurfaceInputControl, type SurfaceInputControl } from '../../surfaces/inputControl';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import {
    createBrowserSidecarCdpControlAdapter,
    type BrowserSidecarCdpEventCapableTransport,
    type BrowserSidecarCdpEventNotification,
    type BrowserSidecarCdpEventSubscriber,
    type BrowserSidecarViewLifecycleEvent,
} from './controlAdapter';

function harness(attach?: () => Promise<unknown>, controls?: Map<string, SurfaceInputControl>) {
    const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
    const events: BrowserEventV1[] = [];
    const lifecycle: BrowserSidecarViewLifecycleEvent[] = [];
    // CDP is the external Chromium boundary; all binding/event logic stays real.
    const transport: BrowserSidecarCdpEventCapableTransport = {
        openPage: vi.fn(async () => ({ targetId: 'opener-target', sessionId: 'opener-session' })),
        dispatchBrowserCommand: vi.fn(async command => {
            if (command.method === 'Target.attachToTarget') return attach ? attach() : { sessionId: `session:${command.params?.targetId}` };
            return command.method === 'Target.closeTarget' ? { success: true } : {};
        }),
        dispatchPageCommand: vi.fn(async command => {
            if (command.method === 'Page.getFrameTree') return { frameTree: { frame: { id: command.targetId, loaderId: 'document-loader', url: 'https://example.test/popup' } } };
            if (command.method === 'Runtime.evaluate') return { result: { value: 'complete' } };
            if (command.method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ id: 1, title: 'Popup' }] };
            return {};
        }),
        subscribeCdpEvents(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser', sidecarId: 'sidecar', transport,
        ...(controls ? { resolveInputControl: (view: { viewId: string }) => {
            let control = controls.get(view.viewId);
            if (!control) { control = createSurfaceInputControl(); controls.set(view.viewId, control); }
            return control;
        } } : {}) });
    adapter.subscribeBrowserEvents(event => events.push(BrowserEventV1Schema.parse(event)));
    adapter.subscribeViewLifecycle(event => lifecycle.push(event));
    async function open() {
        expect(await adapter.dispatchCommand({ kind: 'openView', commandId: 'open', focus: true, browserSessionId: 'browser', viewId: 'opener',
            platform: 'web', target: { kind: 'externalUrl', targetId: 'intent', url: 'https://example.test/' } })).toMatchObject({ status: 'dispatched' });
        // The opener publishes its own viewOpened event. Observe only subsequent popup effects.
        events.length = 0;
    }
    function emit(notification: BrowserSidecarCdpEventNotification) { for (const listener of [...listeners]) listener(notification); }
    function popup(targetId = 'popup-target', openerId = 'opener-target', url = 'https://example.test/popup') {
        emit({ method: 'Target.targetCreated', params: { targetInfo: { targetId, openerId, type: 'page', url } } });
    }
    return { adapter, transport, events, lifecycle, listeners, open, emit, popup };
}

describe('browser sidecar popup adoption', () => {
    it('overlaps popup history with pending readiness after frame bootstrap', async () => {
        const h = harness();
        await h.open();
        let releaseReadiness!: (value: unknown) => void;
        let releaseHistory!: (value: unknown) => void;
        const readiness = new Promise<unknown>(resolve => { releaseReadiness = resolve; });
        const history = new Promise<unknown>(resolve => { releaseHistory = resolve; });
        const methods: string[] = [];
        vi.mocked(h.transport.dispatchPageCommand).mockImplementation(async command => {
            methods.push(command.method);
            if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
                id: 'popup-target', loaderId: 'popup-loader', url: 'https://example.test/popup',
            } } };
            if (command.method === 'Runtime.evaluate') return readiness;
            if (command.method === 'Page.getNavigationHistory') return history;
            return {};
        });
        h.popup();
        try {
            await vi.waitFor(() => expect(methods).toContain('Page.getNavigationHistory'));
            expect(methods.slice(0, 2)).toEqual(['Page.enable', 'Page.getFrameTree']);
            const opened = h.events.find(event => event.kind === 'viewOpened');
            expect(opened).toMatchObject({ openerViewId: 'opener' });
            if (!opened || opened.kind !== 'viewOpened') throw new Error('Missing popup event');
            expect(h.adapter.getNavigationState(opened)).toMatchObject({ loadingState: 'loading' });
        } finally {
            releaseReadiness({ result: { type: 'string', value: 'complete' } });
            releaseHistory({ currentIndex: 1, entries: [{ id: 1 }, { id: 2, title: 'Popup history' }, { id: 3 }] });
            await vi.waitFor(() => expect(h.events).toContainEqual(expect.objectContaining({
                kind: 'navigationStateChanged', loadingState: 'ready', title: 'Popup history', canGoBack: true, canGoForward: true,
            })));
            h.adapter.dispose();
        }
    });

    it('adopts an owned popup once, publishes its real binding and allows normal child control/close', async () => {
        const h = harness();
        await h.open();
        h.popup();
        h.popup();
        await vi.waitFor(() => expect(h.events.filter(event => event.kind === 'viewOpened')).toHaveLength(1));
        const opened = h.events.find(event => event.kind === 'viewOpened');
        if (!opened || opened.kind !== 'viewOpened') throw new Error('Missing popup event');
        expect(opened).toMatchObject({ browserSessionId: 'browser', openerViewId: 'opener', currentUrl: 'https://example.test/popup' });
        const broker = createBrowserDaemonControlBroker();
        broker.registerAdapter(h.adapter);
        const routes = createBrowserDaemonControlRoutes({ broker });
        const discovered = routes.listViews('browser').find(view => view.viewId === opened.viewId);
        expect(discovered?.events.find(event => event.kind === 'viewOpened')).toMatchObject({
            browserSessionId: 'browser', viewId: opened.viewId, openerViewId: 'opener',
            currentUrl: 'https://example.test/popup',
        });
        h.emit({ method: 'Page.navigatedWithinDocument', sessionId: 'session:popup-target',
            params: { frameId: 'popup-target', url: 'https://example.test/popup#complete' } });
        expect(routes.listViews('browser').find(view => view.viewId === opened.viewId)?.events
            .find(event => event.kind === 'viewOpened')).toMatchObject({
                openerViewId: 'opener', currentUrl: 'https://example.test/popup#complete',
            });
        expect(h.adapter.resolvePageHandle(opened)).toEqual({ targetId: 'popup-target', sessionId: 'session:popup-target' });
        expect(h.lifecycle).toContainEqual({ type: 'bound', browserSessionId: 'browser', viewId: opened.viewId });
        expect(h.transport.dispatchBrowserCommand).toHaveBeenCalledWith({ method: 'Target.attachToTarget', params: { targetId: 'popup-target', flatten: true } });
        const navigation = h.adapter.dispatchCommand({ kind: 'navigate', commandId: 'navigate-child', browserSessionId: 'browser', viewId: opened.viewId,
            url: 'https://example.test/next' });
        h.emit({ method: 'Page.frameNavigated', sessionId: 'session:popup-target', params: {
            frame: { id: 'popup-target', loaderId: 'next-loader', url: 'https://example.test/next' },
        } });
        expect(await navigation).toMatchObject({ status: 'dispatched' });
        expect(await h.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close-child', browserSessionId: 'browser', viewId: opened.viewId })).toMatchObject({ status: 'dispatched' });
        expect(h.adapter.resolvePageHandle(opened)).toBeNull();
        // A closed view stays listed as closed, so a reader learns why it is gone.
        expect(routes.listViews('browser').find(view => view.viewId === opened.viewId)?.events.map(event => event.kind)).toEqual(['viewClosed']);
        expect(h.lifecycle).toContainEqual({ type: 'unbound', browserSessionId: 'browser', viewId: opened.viewId, sourceDestroyed: true });
        h.adapter.dispose();
    });

    it('keeps zero idle listeners and performs no CDP work for unrelated target arrivals', async () => {
        const h = harness();
        expect(h.listeners.size).toBe(0);
        await h.open();
        expect(h.listeners.size).toBe(1);
        const before = vi.mocked(h.transport.dispatchBrowserCommand).mock.calls.length;
        h.popup('foreign', 'unowned');
        h.emit({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'worker', openerId: 'opener-target', type: 'worker' } } });
        expect(vi.mocked(h.transport.dispatchBrowserCommand).mock.calls.length).toBe(before);
        await h.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId: 'browser', viewId: 'opener' });
        expect(h.listeners.size).toBe(0);
        h.adapter.dispose();
    });

    it.each(['close', 'dispose'] as const)('does not bind a late attachment after opener %s', async action => {
        let acknowledge!: (value: unknown) => void;
        const h = harness(() => new Promise(resolve => { acknowledge = resolve; }));
        await h.open();
        h.popup();
        expect(h.transport.dispatchBrowserCommand).toHaveBeenCalledWith({ method: 'Target.attachToTarget', params: { targetId: 'popup-target', flatten: true } });
        if (action === 'close') await h.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId: 'browser', viewId: 'opener' });
        else h.adapter.dispose();
        acknowledge({ sessionId: 'late-session' });
        await vi.waitFor(() => expect(h.transport.dispatchBrowserCommand).toHaveBeenCalledWith({ method: 'Target.detachFromTarget', params: { sessionId: 'late-session' } }));
        expect(h.events.some(event => event.kind === 'viewOpened')).toBe(false);
        expect(h.adapter.listViews?.('browser')).toEqual([]);
        h.adapter.dispose();
    });

    it('reports attachment failure without publishing a tab or leaking CDP errors', async () => {
        const h = harness(async () => { throw new Error('private CDP endpoint'); });
        await h.open();
        h.popup();
        await vi.waitFor(() => expect(h.events).toContainEqual(expect.objectContaining({ kind: 'adapterUnavailable', viewId: 'opener', reasonCode: 'popup_adoption_failed' })));
        expect(h.events.some(event => event.kind === 'viewOpened')).toBe(false);
        expect(h.adapter.listViews?.('browser')).toHaveLength(1);
        expect(JSON.stringify(h.events)).not.toContain('private CDP endpoint');
        h.adapter.dispose();
    });

    it('inherits the confidential opener hold before child capture becomes reachable', async () => {
        const controls = new Map<string, SurfaceInputControl>();
        const h = harness(undefined, controls);
        await h.open();
        await controls.get('opener')?.beginConfidentialityHold();
        h.popup('private-popup', 'opener-target', 'https://example.test/secret');
        await vi.waitFor(() => expect(h.events.some(event => event.kind === 'viewOpened')).toBe(true));
        const opened = h.events.find(event => event.kind === 'viewOpened');
        if (!opened || opened.kind !== 'viewOpened') throw new Error('Missing popup');
        expect(controls.get(opened.viewId)?.isObservationHeld()).toBe(true);
        expect(opened.currentUrl).toBeUndefined();
        const discovered = h.adapter.listViews?.('browser').find(view => view.viewId === opened.viewId);
        expect(discovered?.events.find(event => event.kind === 'viewOpened')).toMatchObject({ openerViewId: 'opener' });
        expect(JSON.stringify(discovered)).not.toContain('/secret');
        expect(JSON.stringify(h.events)).not.toContain('/secret');
        h.adapter.dispose();
    });

    it('unbinds a popup closed by its page and adopts about:blank before its HTTP navigation', async () => {
        const h = harness();
        await h.open();
        h.popup('blank-popup', 'opener-target', 'about:blank');
        await vi.waitFor(() => expect(h.events.some(event => event.kind === 'viewOpened')).toBe(true));
        const opened = h.events.find(event => event.kind === 'viewOpened');
        if (!opened || !('viewId' in opened)) throw new Error('Missing popup');
        h.emit({ method: 'Target.targetDestroyed', params: { targetId: 'blank-popup' } });
        expect(h.adapter.resolvePageHandle(opened)).toBeNull();
        expect(h.events).toContainEqual(expect.objectContaining({ kind: 'viewClosed', viewId: opened.viewId }));
        h.adapter.dispose();
    });

    it('accepts the close acknowledgement when Chromium publishes destruction first', async () => {
        const h = harness();
        await h.open();
        vi.mocked(h.transport.dispatchBrowserCommand).mockImplementation(async command => {
            if (command.method === 'Target.closeTarget') {
                h.emit({ method: 'Target.targetDestroyed', params: { targetId: command.params?.targetId } });
                return { success: true };
            }
            return {};
        });
        expect(await h.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId: 'browser', viewId: 'opener' }))
            .toMatchObject({ status: 'dispatched' });
        expect(h.events.filter(event => event.kind === 'viewClosed')).toHaveLength(1);
        expect(h.lifecycle.filter(event => event.type === 'unbound')).toHaveLength(1);
        h.adapter.dispose();
    });
});
