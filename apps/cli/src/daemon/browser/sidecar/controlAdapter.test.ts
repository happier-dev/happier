import {
    BrowserCommandDispatchResultV1Schema,
    type BrowserCommandV1,
} from '@happier-dev/protocol/browser/control/v1';
import { describe, expect, it, vi } from 'vitest';
import { createBrowserSidecarCdpControlAdapter, type BrowserSidecarCdpEventSubscriber } from './controlAdapter';
import { createSurfaceInputControl } from '../../surfaces/inputControl';
import { createBrowserCdpScreencastProducer } from '../capture/cdpScreencast';

type SidecarCdpPageHandle = Readonly<{
    targetId: string;
    sessionId?: string;
}>;

type SidecarCdpControlTransport = Readonly<{
    openPage(input: Readonly<{ url: string; focus: boolean }>): Promise<SidecarCdpPageHandle>;
    dispatchPageCommand(input: SidecarCdpPageHandle & Readonly<{
        method: string;
        params?: Record<string, unknown>;
    }>): Promise<unknown>;
    dispatchBrowserCommand(input: Readonly<{
        method: string;
        params?: Record<string, unknown>;
    }>): Promise<unknown>;
    subscribeCdpEvents?(listener: BrowserSidecarCdpEventSubscriber): () => void;
}>;

type SidecarViewLifecycleEvent = Readonly<{
    type: 'bound' | 'unbound';
    browserSessionId: string;
    viewId: string;
    sourceDestroyed?: boolean;
}>;

type SidecarControlAdapter = Readonly<{
    adapterKind: 'chromiumSidecar';
    ownsView(input: Readonly<{ browserSessionId: string; viewId: string }>): boolean;
    supportsOpenView(command: Extract<BrowserCommandV1, { kind: 'openView' }>): boolean;
    dispatchCommand(command: BrowserCommandV1): Promise<unknown>;
    subscribeViewLifecycle(listener: (event: SidecarViewLifecycleEvent) => void): () => void;
}>;

type ControlAdapterModule = Readonly<{
    createBrowserSidecarCdpControlAdapter?: (input: Readonly<{
        browserSessionId: string;
        sidecarId: string;
        transport: SidecarCdpControlTransport;
    }>) => SidecarControlAdapter;
}>;

async function loadControlAdapter(): Promise<ControlAdapterModule | null> {
    return import('./controlAdapter') as Promise<ControlAdapterModule | null>;
}

function externalOpenViewCommand(
    overrides: Partial<Extract<BrowserCommandV1, { kind: 'openView' }>> = {},
): Extract<BrowserCommandV1, { kind: 'openView' }> {
    const { focus = true, ...rest } = overrides;
    return {
        kind: 'openView',
        commandId: 'command_open',
        browserSessionId: 'browser_session_1',
        viewId: 'view_1',
        platform: 'web',
        focus,
        target: {
            kind: 'externalUrl',
            targetId: 'target_external_1',
            url: 'https://browser.example.test/start',
        },
        ...rest,
    };
}

function navigateCommand(
    overrides: Partial<Extract<BrowserCommandV1, { kind: 'navigate' }>> = {},
): Extract<BrowserCommandV1, { kind: 'navigate' }> {
    return {
        kind: 'navigate',
        commandId: 'command_navigate',
        browserSessionId: 'browser_session_1',
        viewId: 'view_1',
        url: 'https://browser.example.test/next',
        ...overrides,
    };
}

function createTransport(overrides: Partial<SidecarCdpControlTransport> = {}): SidecarCdpControlTransport {
    return {
        openPage: vi.fn(async () => ({
            targetId: 'cdp_target_secret',
            sessionId: 'cdp_session_secret',
        })),
        dispatchPageCommand: vi.fn(async (input) => {
            if (input.method === 'Page.getNavigationHistory') {
                return {
                    currentIndex: 1,
                    entries: [
                        { id: 10, url: 'https://browser.example.test/back' },
                        { id: 11, url: 'https://browser.example.test/current' },
                        { id: 12, url: 'https://browser.example.test/forward' },
                    ],
                };
            }
            return {};
        }),
        dispatchBrowserCommand: vi.fn(async input => input.method === 'Target.closeTarget' ? { success: true } : {}),
        ...overrides,
    };
}

describe('browser sidecar CDP control adapter', () => {
    it.each([
        { ending: 'beforeunload', error: 'adapter_unavailable' },
        { ending: '204', error: 'adapter_unavailable' },
        { ending: 'download', error: 'adapter_unavailable' },
        { ending: 'unreachable', error: 'navigation_failed' },
        { ending: 'stop', error: 'adapter_unavailable' },
        { ending: 'closed', error: 'view_not_found' },
        { ending: 'abort', error: 'request_aborted', completion: 'known' },
        { ending: 'deadline', error: 'adapter_unavailable', completion: 'known' },
    ])('ends a reload without a committed document after $ending', async ({ ending, error, completion }) => {
        let emit!: BrowserSidecarCdpEventSubscriber;
        const open = externalOpenViewCommand();
        const url = 'https://browser.example.test/start';
        const reply = Promise.withResolvers<unknown>();
        const adapter = createBrowserSidecarCdpControlAdapter({
            browserSessionId: open.browserSessionId, sidecarId: 'sidecar', transport: createTransport({
                subscribeCdpEvents(listener) { emit = listener; return () => undefined; },
                dispatchPageCommand: async command => {
                    if (command.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'old', url } } };
                    if (command.method === 'Page.reload') return reply.promise;
                    return {};
                },
            }),
        });
        const send = (method: string, params: Record<string, unknown>) => emit({ method, sessionId: 'cdp_session_secret', params });
        const abort = new AbortController();
        const view = { browserSessionId: open.browserSessionId, viewId: open.viewId };
        try {
            await adapter.dispatchCommand(open);
            const reload = adapter.dispatchCommand({ ...view, kind: 'reload', commandId: 'reload' }, {
                signal: abort.signal, ...(ending === 'deadline' ? { deadlineMs: Date.now() + 50 } : {}),
            });
            if (ending !== 'beforeunload') reply.resolve({});
            await new Promise<void>(resolve => setImmediate(resolve));
            if (ending === 'beforeunload') send('Page.javascriptDialogOpening', { type: 'beforeunload' });
            if (ending === '204') {
                send('Page.frameStartedNavigating', { frameId: 'main', loaderId: 'new' });
                send('Page.frameStoppedLoading', { frameId: 'main' });
            }
            if (ending === 'download') emit({ method: 'Browser.downloadWillBegin', params: { frameId: 'main', url } });
            if (ending === 'unreachable') send('Page.frameNavigated', {
                frame: { id: 'main', loaderId: 'error', url: 'chrome-error://chromewebdata/', unreachableUrl: url },
            });
            if (ending === 'stop') await adapter.dispatchCommand({ ...view, kind: 'stop', commandId: 'stop' });
            if (ending === 'closed') await adapter.dispatchCommand({ ...view, kind: 'closeView', commandId: 'close' });
            if (ending === 'abort') abort.abort();
            expect(await reload).toMatchObject({ status: 'failed', error: { code: error }, ...(completion ? { completion } : {}) });
        } finally {
            reply.resolve({});
            adapter.dispose();
        }
    }, 1_000);

    it('does not settle a reload when the old document changes its URL', async () => {
        let emit!: BrowserSidecarCdpEventSubscriber;
        const open = externalOpenViewCommand();
        const url = 'https://browser.example.test/start';
        const adapter = createBrowserSidecarCdpControlAdapter({
            browserSessionId: open.browserSessionId, sidecarId: 'sidecar', transport: createTransport({
                subscribeCdpEvents(listener) { emit = listener; return () => undefined; },
                dispatchPageCommand: async command => command.method === 'Page.getFrameTree'
                    ? { frameTree: { frame: { id: 'main', loaderId: 'old', url } } } : {},
            }),
        });
        const send = (method: string, params: Record<string, unknown>) => emit({ method, sessionId: 'cdp_session_secret', params });
        try {
            await adapter.dispatchCommand(open);
            let settled = false;
            const reload = Promise.resolve(adapter.dispatchCommand({ browserSessionId: open.browserSessionId, viewId: open.viewId,
                kind: 'reload', commandId: 'reload' })).then(result => { settled = true; return result; });
            send('Page.navigatedWithinDocument', { frameId: 'main', url: `${url}#within` });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled).toBe(false);
            send('Page.frameNavigated', { frame: { id: 'main', loaderId: 'new', url } });
            expect(await reload).toMatchObject({ status: 'dispatched', events: [{ navigationGeneration: 2 }] });
        } finally {
            adapter.dispose();
        }
    });

    it.each(['ready', 'closed'] as const)('settles captured navigation from the new document or its close (%s)', async outcome => {
        let emit!: BrowserSidecarCdpEventSubscriber;
        const oldUrl = 'https://browser.example.test/start';
        const newUrl = 'https://browser.example.test/next';
        const adapter = createBrowserSidecarCdpControlAdapter({
            browserSessionId: 'browser_session_1', sidecarId: 'sidecar', transport: {
                ...createTransport({ dispatchPageCommand: async request => {
                    if (request.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'old', url: oldUrl } } };
                    if (request.method === 'Runtime.evaluate') return { result: { value: 'complete' } };
                    if (request.method === 'Page.navigate') return { frameId: 'main', loaderId: 'new' };
                    return {};
                } }),
                subscribeCdpEvents(listener) { emit = listener; return () => undefined; },
            },
        });
        const open = externalOpenViewCommand({ retireOnAbort: true });
        const navigate = navigateCommand();
        const lifetime = new AbortController();
        const send = (method: string, params: Record<string, unknown>) => emit({ method, sessionId: 'cdp_session_secret', params });
        try {
            expect(await adapter.dispatchCommand(open, { signal: lifetime.signal })).toMatchObject({ status: 'dispatched' });
            let settled = false;
            const navigating = (async () => {
                const result = await adapter.dispatchCommand(navigate, { signal: lifetime.signal });
                settled = true;
                return result;
            })();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled).toBe(false);
            if (outcome === 'closed') {
                await adapter.dispatchCommand({ ...navigate, kind: 'closeView' });
                expect(await navigating).toMatchObject({ status: 'failed', error: { code: 'view_not_found' } });
            } else {
                send('Page.frameNavigated', { frame: { id: 'main', loaderId: 'new', url: newUrl } });
                send('Page.frameStoppedLoading', { frameId: 'main' });
                expect(await navigating).toMatchObject({ status: 'dispatched', events: [
                    expect.objectContaining({ kind: 'navigationStateChanged', currentUrl: newUrl,
                        navigationGeneration: 1, loadingState: 'ready' }),
                ] });
            }
        } finally { adapter.dispose(); }
    });

    it.each(['ready', 'closed', 'cancelled', 'failed', 'interactive'] as const)(
        'settles a loading page when %s',
        async outcome => {
            const command = externalOpenViewCommand(outcome === 'interactive' ? {} : { retireOnAbort: true });
            const lifetime = new AbortController();
            let emit!: BrowserSidecarCdpEventSubscriber;
            const readiness = Promise.withResolvers<unknown>();
            const transport = {
                ...createTransport({ dispatchPageCommand: async request => {
                    if (request.method === 'Page.getFrameTree') {
                        return { frameTree: { frame: { id: 'main', loaderId: 'document', url: 'https://browser.example.test/start' } } };
                    }
                    if (request.method === 'Runtime.evaluate') {
                        if (outcome === 'closed') return readiness.promise;
                        return { result: { value: 'loading' } };
                    }
                    return {};
                } }),
                subscribeCdpEvents(listener: BrowserSidecarCdpEventSubscriber) {
                    emit = listener;
                    return () => undefined;
                },
            };
            const adapter = createBrowserSidecarCdpControlAdapter({
                browserSessionId: command.browserSessionId, sidecarId: 'sidecar', transport,
            });
            let settled = false;
            const opening = Promise.resolve(adapter.dispatchCommand(command, { signal: lifetime.signal })).then(result => {
                settled = true;
                return result;
            });
            try {
                // Keep the readiness probe in flight during close. Other cases drain it first.
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(adapter.getNavigationState(command)?.loadingState).toBe('loading');
                expect(settled).toBe(outcome === 'interactive');
                if (outcome === 'ready') {
                    emit({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret',
                        params: { frame: { id: 'main', loaderId: 'redirect', url: 'https://redirect.test/' } } });
                    emit({ method: 'Page.frameStoppedLoading', sessionId: 'cdp_session_secret', params: { frameId: 'main' } });
                    await expect(opening).resolves.toMatchObject({ status: 'dispatched', events: expect.arrayContaining([
                        expect.objectContaining({ kind: 'navigationStateChanged', currentUrl: 'https://redirect.test/',
                            navigationGeneration: 1, loadingState: 'ready' }),
                    ]) });
                    expect(transport.openPage).toHaveBeenCalledOnce();
                    expect(adapter.ownsView(command)).toBe(true);
                } else if (outcome === 'closed') {
                    await adapter.dispatchCommand({ kind: 'closeView', commandId: 'close',
                        browserSessionId: command.browserSessionId, viewId: command.viewId });
                    await expect(opening).resolves.toMatchObject({ status: 'failed', error: { code: 'view_not_found' } });
                    expect(adapter.ownsView(command)).toBe(false);
                } else if (outcome === 'cancelled') {
                    lifetime.abort();
                    await expect(opening).resolves.toMatchObject({ status: 'failed' });
                    expect(adapter.ownsView(command)).toBe(false);
                } else if (outcome === 'failed') {
                    emit({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: {
                        frame: { id: 'main', loaderId: 'error', url: 'chrome-error://chromewebdata/',
                            unreachableUrl: 'https://browser.example.test/start' },
                    } });
                    emit({ method: 'Page.frameStoppedLoading', sessionId: 'cdp_session_secret', params: { frameId: 'main' } });
                    await expect(opening).resolves.toMatchObject({ status: 'failed', completion: 'known',
                        error: { code: 'adapter_unavailable', message: expect.stringContaining('Chromium could not load') } });
                    expect(adapter.getNavigationState(command)?.loadingState).toBe('failed');
                } else {
                    await expect(opening).resolves.toMatchObject({ status: 'dispatched', events: expect.arrayContaining([
                        expect.objectContaining({ kind: 'navigationStateChanged', loadingState: 'loading' }),
                    ]) });
                }
            } finally {
                lifetime.abort();
                adapter.dispose();
                readiness.resolve({});
                await opening;
            }
        },
    );

    it('retains the current target when native target navigation is not acknowledged', async () => {
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: createTransport({ dispatchPageCommand: async input => {
                if (input.method === 'Page.navigate') throw new Error('CDP connection lost');
                return {};
            } }) });
        const open = externalOpenViewCommand();
        await adapter.dispatchCommand(open);
        const handle = adapter.resolvePageHandle(open);
        const result = await adapter.dispatchCommand({ kind: 'setTarget', commandId: 'change-target',
            browserSessionId: open.browserSessionId, viewId: open.viewId,
            target: { kind: 'externalUrl', targetId: 'changed', url: 'https://browser.example.test/changed' } });
        expect(result).toMatchObject({ status: 'failed', completion: 'unknown' });
        expect(adapter.resolvePageHandle(open)).toEqual(handle);
        expect(adapter.listViews?.(open.browserSessionId)[0]?.events)
            .toContainEqual(expect.objectContaining({ kind: 'viewOpened', target: open.target }));
        adapter.dispose();
    });

    it('publishes current adapter and diagnostic facts for every discovered view', async () => {
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: createTransport() });
        await adapter.dispatchCommand(externalOpenViewCommand());
        const snapshot = adapter.listViews?.('browser_session_1')[0];
        expect(snapshot?.events.find(event => event.kind === 'viewOpened')).toMatchObject({
            target: externalOpenViewCommand().target, adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
            adapterCapabilities: { supportedTargetKinds: ['externalUrl'], supportsPopups: true,
                contextKinds: ['browserPageReference', 'browserScreenshot', 'browserAnnotation'],
                diagnosticsFidelityByFamily: { console: 'cdp', network: 'cdp', pageError: 'cdp', pageInfo: 'cdp' } },
        });
        adapter.dispose();
    });

    it('keeps discovery events stable across equal reads and publishes only changed navigation', async () => {
        let listener: BrowserSidecarCdpEventSubscriber | undefined;
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: callback => { listener = callback; return () => undefined; } } });
        await adapter.dispatchCommand(externalOpenViewCommand());
        const before = adapter.listViews?.('browser_session_1')[0]?.events;
        for (let refresh = 0; refresh < 3; refresh += 1) {
            expect(adapter.listViews?.('browser_session_1')[0]?.events).toEqual(before);
        }
        const events: unknown[] = [];
        adapter.subscribeBrowserEvents(event => events.push(event));
        const title = { method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'cdp_target_secret', title: 'Changed' } } };
        listener?.(title);
        listener?.(title);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ kind: 'navigationStateChanged', title: 'Changed' });
        expect(adapter.listViews?.('browser_session_1')[0]?.events.filter(event => event.kind === 'navigationStateChanged')).toEqual(events);
        adapter.dispose();
    });
    it('retains the confidential page binding when an in-flight replacement opens late', async () => {
        const control = createSurfaceInputControl();
        const transport = createTransport();
        const adapter = createBrowserSidecarCdpControlAdapter({
            browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1', transport,
            resolveInputControl: () => control,
        });
        await adapter.dispatchCommand(externalOpenViewCommand());
        let finishOpen!: (page: SidecarCdpPageHandle) => void;
        vi.mocked(transport.openPage).mockImplementationOnce(() => new Promise(resolve => { finishOpen = resolve; }));
        const replacement = adapter.dispatchCommand(externalOpenViewCommand());
        await control.beginConfidentialityHold();
        finishOpen({ targetId: 'replacement_target', sessionId: 'replacement_session' });
        expect(await replacement).toMatchObject({ status: 'failed', completion: 'unknown',
            error: { code: 'permission_denied', retryable: false } });
        expect(adapter.resolvePageHandle({ browserSessionId: 'browser_session_1', viewId: 'view_1' })).toEqual({
            targetId: 'cdp_target_secret', sessionId: 'cdp_session_secret',
        });
        expect(transport.dispatchBrowserCommand).toHaveBeenCalledWith(expect.objectContaining({
            method: 'Target.closeTarget', params: { targetId: 'replacement_target' },
        }));
        expect(await adapter.dispatchCommand(externalOpenViewCommand())).toMatchObject({ status: 'failed', completion: 'known',
            error: { code: 'permission_denied', retryable: false } });
        expect(transport.openPage).toHaveBeenCalledTimes(2);
        adapter.dispose();
    });

    it.each(['Page.enable failure', 'abort during setup'])('keeps the original page and its viewers after %s', async fault => {
        const original = { targetId: 'original', sessionId: 'original-session' };
        const candidate = { targetId: 'candidate', sessionId: 'candidate-session' };
        const originalLifetime = new AbortController();
        const replacementLifetime = new AbortController();
        const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
        const emit: BrowserSidecarCdpEventSubscriber = event => {
            for (const listener of [...listeners]) listener(event);
        };
        const transport = {
            ...createTransport({
                openPage: vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(candidate),
                dispatchPageCommand: vi.fn(async command => {
                    if (command.targetId === candidate.targetId) {
                        if (command.method === 'Page.enable' && fault === 'Page.enable failure') throw new Error('Page could not be enabled');
                        if (command.method === 'Page.getFrameTree') {
                            emit({ method: 'Page.frameNavigated', sessionId: candidate.sessionId, params: {
                                frame: { id: 'candidate-frame', loaderId: 'candidate-document', url: 'https://candidate.test/' },
                            } });
                            replacementLifetime.abort();
                        }
                    }
                    if (command.targetId === original.targetId && command.method === 'Page.getFrameTree') {
                        return { frameTree: { frame: { id: 'main', loaderId: 'document', url: 'https://browser.example.test/start' } } };
                    }
                    if (command.targetId === original.targetId && command.method === 'Runtime.evaluate') {
                        return { result: { value: 'complete' } };
                    }
                    return {};
                }),
            }),
            subscribeCdpEvents(listener: BrowserSidecarCdpEventSubscriber) {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
        };
        const open = externalOpenViewCommand({ retireOnAbort: true });
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: open.browserSessionId, sidecarId: 'sidecar_1', transport });
        const producer = createBrowserCdpScreencastProducer({ contextCapture: { transport,
            subscribeCdpEvents: transport.subscribeCdpEvents, resolvePageHandle: adapter.resolvePageHandle,
            subscribeViewLifecycle: adapter.subscribeViewLifecycle } });
        const boundTargets: (string | undefined)[] = [];
        adapter.subscribeViewLifecycle(event => boundTargets.push(adapter.resolvePageHandle(event)?.targetId));
        const events: unknown[] = [];
        const onFrame = vi.fn();
        const onError = vi.fn();
        const closedTargets = () => vi.mocked(transport.dispatchBrowserCommand).mock.calls
            .flatMap(([command]) => command.method === 'Target.closeTarget' ? [command.params?.targetId] : []);
        try {
            expect(await adapter.dispatchCommand(open, { signal: originalLifetime.signal })).toMatchObject({ status: 'dispatched' });
            adapter.subscribeBrowserEvents(event => events.push(event));
            expect(await producer.start({ view: open, purpose: 'humanViewer', onFrame, onError })).not.toBeNull();

            const replacement = externalOpenViewCommand({ commandId: 'replace' });
            expect(await adapter.dispatchCommand(replacement, { signal: replacementLifetime.signal }))
                .toMatchObject({ status: 'failed', error: { code: fault === 'Page.enable failure' ? 'adapter_unavailable' : 'request_aborted' } });
            expect(closedTargets()).toEqual([candidate.targetId]);
            expect(boundTargets).toEqual([original.targetId]);

            const navigation = adapter.dispatchCommand(navigateCommand());
            expect(transport.dispatchPageCommand).toHaveBeenCalledWith(expect.objectContaining({ ...original, method: 'Page.navigate' }));
            emit({ method: 'Page.frameNavigated', sessionId: original.sessionId, params: {
                frame: { id: 'original-frame', loaderId: 'original-document', url: 'https://original.test/continued' },
            } });
            expect(await navigation).toMatchObject({ status: 'dispatched' });
            emit({ method: 'Page.screencastFrame', sessionId: original.sessionId, params: { sessionId: 1, data: 'AQID' } });
            expect(events).toEqual([expect.objectContaining({ kind: 'navigationStateChanged',
                currentUrl: 'https://original.test/continued', navigationGeneration: 1 })]);
            expect(onFrame).toHaveBeenCalledWith(expect.objectContaining({ dataBase64: 'AQID' }));
            expect(onError).not.toHaveBeenCalled();

            originalLifetime.abort();
            expect(closedTargets()).toEqual([candidate.targetId, original.targetId]);
            await Promise.resolve();
            expect(adapter.ownsView(open)).toBe(false);
        } finally {
            await producer.dispose();
            adapter.dispose();
        }
    });

    it.each(['close', 'replace', 'original destroyed', 'candidate destroyed', 'dispose'] as const)(
        'settles a pending replacement after %s without reviving an obsolete binding',
        async outcome => {
            const original = { targetId: 'original', sessionId: 'original-session' };
            const candidate = { targetId: 'candidate', sessionId: 'candidate-session' };
            const winner = { targetId: 'winner', sessionId: 'winner-session' };
            let emit!: BrowserSidecarCdpEventSubscriber;
            let enterSetup!: () => void;
            let finishSetup!: () => void;
            const entered = new Promise<void>(resolve => { enterSetup = resolve; });
            const pending = new Promise<void>(resolve => { finishSetup = resolve; });
            const transport = {
                ...createTransport({
                    openPage: vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(candidate).mockResolvedValueOnce(winner),
                    dispatchPageCommand: async command => {
                        if (command.targetId === candidate.targetId && command.method === 'Page.enable') {
                            enterSetup();
                            await pending;
                        }
                        return {};
                    },
                }),
                subscribeCdpEvents(listener: BrowserSidecarCdpEventSubscriber) {
                    emit = listener;
                    return () => undefined;
                },
            };
            const open = externalOpenViewCommand();
            const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: open.browserSessionId, sidecarId: 'sidecar_1', transport });
            expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
            const replacement = adapter.dispatchCommand({ ...open, commandId: 'pending' });
            try {
                await entered;
                expect(adapter.resolvePageHandle(open)).toEqual(original);
                if (outcome === 'close') {
                    const { browserSessionId, viewId } = open;
                    expect(await adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId, viewId }))
                        .toMatchObject({ status: 'dispatched' });
                } else if (outcome === 'replace') {
                    emit({ method: 'Page.frameNavigated', sessionId: original.sessionId, params: {
                        frame: { id: 'main', loaderId: 'original', url: 'https://browser.example.test/start' },
                    } });
                    emit({ method: 'Page.frameNavigated', sessionId: original.sessionId, params: {
                        frame: { id: 'main', loaderId: 'updated', url: 'https://original.test/updated' },
                    } });
                    expect(await adapter.dispatchCommand({ ...open, commandId: 'winner' })).toMatchObject({
                        status: 'dispatched', events: expect.arrayContaining([
                            expect.objectContaining({ kind: 'navigationStateChanged', navigationGeneration: 2 }),
                        ]),
                    });
                } else if (outcome === 'dispose') {
                    adapter.dispose();
                } else {
                    emit({ method: 'Target.targetDestroyed', params: {
                        targetId: outcome === 'original destroyed' ? original.targetId : candidate.targetId,
                    } });
                }
                finishSetup();
                expect(await replacement).toMatchObject({ status: 'failed' });
                expect(adapter.resolvePageHandle(open)).toEqual(outcome === 'replace' ? winner
                    : outcome === 'candidate destroyed' ? original : null);
                expect(vi.mocked(transport.dispatchBrowserCommand).mock.calls
                    .flatMap(([command]) => command.method === 'Target.closeTarget' ? [command.params?.targetId] : []))
                    .toEqual(outcome === 'close' || outcome === 'replace' ? [original.targetId, candidate.targetId]
                        : outcome === 'candidate destroyed' ? [] : [candidate.targetId]);
            } finally {
                finishSetup();
                adapter.dispose();
            }
        },
    );

    it('unbinds every owned view on disposal and rejects a pending open completion', async () => {
        let finishOpen: ((page: SidecarCdpPageHandle) => void) | undefined;
        const transport = createTransport();
        const adapter = createBrowserSidecarCdpControlAdapter({
            browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1', transport,
        });
        const events: SidecarViewLifecycleEvent[] = [];
        adapter.subscribeViewLifecycle(event => events.push(event));
        await adapter.dispatchCommand(externalOpenViewCommand());
        vi.mocked(transport.openPage).mockImplementationOnce(() => new Promise(resolve => { finishOpen = resolve; }));
        const opening = adapter.dispatchCommand(externalOpenViewCommand({ viewId: 'pending' }));
        expect('dispose' in adapter).toBe(true);
        if (!('dispose' in adapter) || typeof adapter.dispose !== 'function') return;
        adapter.dispose();
        finishOpen?.({ targetId: 'late', sessionId: 'late' });
        expect(await opening).toMatchObject({ status: 'failed', error: { code: 'browser_adapter_unavailable' } });
        expect(events).toEqual([
            { type: 'bound', browserSessionId: 'browser_session_1', viewId: 'view_1' },
            { type: 'unbound', browserSessionId: 'browser_session_1', viewId: 'view_1' },
        ]);
        expect(adapter.resolvePageHandle({ browserSessionId: 'browser_session_1', viewId: 'view_1' })).toBeNull();
        expect(adapter.supportsOpenView(externalOpenViewCommand())).toBe(false);
        adapter.dispose();
        expect(events).toHaveLength(2);
    });

    it.each([false, undefined])('does not retire a page or clear confidential observation on unproven close acknowledgement (%s)', async success => {
        const transport = createTransport({ dispatchBrowserCommand: vi.fn(async () => success === undefined ? {} : { success }) });
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1', transport });
        const lifecycle: SidecarViewLifecycleEvent[] = [];
        adapter.subscribeViewLifecycle(event => lifecycle.push(event));
        await adapter.dispatchCommand(externalOpenViewCommand());
        expect(await adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId: 'browser_session_1', viewId: 'view_1' }))
            .toMatchObject({ status: 'failed', error: { code: 'adapter_unavailable' } });
        expect(adapter.ownsView({ browserSessionId: 'browser_session_1', viewId: 'view_1' })).toBe(true);
        expect(lifecycle).toEqual([{ type: 'bound', browserSessionId: 'browser_session_1', viewId: 'view_1' }]);
        adapter.dispose();
        expect(lifecycle.at(-1)).toEqual({ type: 'unbound', browserSessionId: 'browser_session_1', viewId: 'view_1' });
    });
    it('publishes engine redirects, title/loading and document generations through the bound view', async () => {
        let listener: BrowserSidecarCdpEventSubscriber | undefined;
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: callback => { listener = callback; return () => undefined; } },
        });
        const events: unknown[] = [];
        adapter.subscribeBrowserEvents(event => events.push(event));
        const opened = await adapter.dispatchCommand(externalOpenViewCommand());
        expect(opened).toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ kind: 'navigationStateChanged', navigationGeneration: 0 })]) });
        listener?.({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: { frame: { id: 'sub', parentId: 'main', loaderId: 'sub_loader', url: 'https://child.test/' } } });
        expect(adapter.getNavigationState({ browserSessionId: 'browser_session_1', viewId: 'view_1' })?.navigationGeneration).toBe(0);
        listener?.({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: { frame: { id: 'main', loaderId: 'document_1', url: 'https://redirect.test/' } } });
        listener?.({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'cdp_target_secret', title: 'Redirected', url: 'https://redirect.test/' } } });
        listener?.({ method: 'Page.frameStoppedLoading', sessionId: 'cdp_session_secret', params: { frameId: 'main' } });
        expect(events.at(-1)).toMatchObject({ kind: 'navigationStateChanged', currentUrl: 'https://redirect.test/', title: 'Redirected', loadingState: 'ready', navigationGeneration: 0 });
        listener?.({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: { frame: { id: 'main', loaderId: 'document_2', url: 'https://redirect.test/' } } });
        const view = { browserSessionId: 'browser_session_1', viewId: 'view_1' };
        expect(adapter.getNavigationState(view)?.navigationGeneration).toBe(1);
        await expect(adapter.awaitInitialDocument({ ...view, navigationGeneration: 0 })).resolves.toBe('stale_navigation');
        await adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId: 'browser_session_1', viewId: 'view_1' });
        const count = events.length;
        listener?.({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: { frame: { id: 'main', loaderId: 'late', url: 'https://late.test/' } } });
        expect(events).toHaveLength(count);
    });
    it.each(['acknowledged', 'failed', 'newer navigation'] as const)(
        'publishes stopped readiness only for the acknowledged document (%s)', async outcome => {
            let listener!: BrowserSidecarCdpEventSubscriber;
            let settleStop!: () => void;
            const acknowledgement = new Promise<void>((resolve, reject) => {
                settleStop = () => outcome === 'failed' ? reject(new Error('CDP stop rejected')) : resolve();
            });
            const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
                transport: { ...createTransport(), subscribeCdpEvents: callback => { listener = callback; return () => undefined; },
                    dispatchPageCommand: async command => {
                        if (command.method === 'Page.stopLoading') return acknowledgement;
                        if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
                            id: 'main', loaderId: 'original', url: 'https://browser.example.test/start',
                        } } };
                        return {};
                    },
                },
            });
            try {
                await adapter.dispatchCommand(externalOpenViewCommand());
                const events: unknown[] = [];
                adapter.subscribeBrowserEvents(event => events.push(event));
                const command = { kind: 'stop', commandId: 'stop', browserSessionId: 'browser_session_1', viewId: 'view_1' } as const;
                const stopped = adapter.dispatchCommand(command);
                expect(adapter.getNavigationState(command)?.loadingState).toBe('loading');
                if (outcome === 'newer navigation') listener({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret',
                    params: { frame: { id: 'main', loaderId: 'next', url: 'https://browser.example.test/next' } } });
                events.length = 0;
                settleStop();
                const result = await stopped;
                const ready = outcome === 'acknowledged';
                expect(adapter.getNavigationState(command)).toMatchObject({ loadingState: ready ? 'ready' : 'loading',
                    navigationGeneration: outcome === 'newer navigation' ? 1 : 0 });
                if (outcome === 'failed') expect(result).toMatchObject({ status: 'failed', error: { code: 'adapter_unavailable' } });
                else expect(result).toMatchObject({ status: 'dispatched', events: expect.arrayContaining([
                    expect.objectContaining({ kind: 'navigationStateChanged', loadingState: ready ? 'ready' : 'loading' }),
                ]) });
                expect(events).toEqual(ready ? [expect.objectContaining({ kind: 'navigationStateChanged', loadingState: 'ready' })] : []);
            } finally { adapter.dispose(); }
        },
    );

    it.each(['live', 'bootstrap'] as const)('publishes the attempted address for a Chromium error document (%s)', async admission => {
        let listener!: BrowserSidecarCdpEventSubscriber;
        const failedUrl = 'http://q94-unavailable.invalid/';
        const frame = { id: 'main', loaderId: 'error_document', url: 'chrome-error://chromewebdata/', unreachableUrl: failedUrl };
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: callback => { listener = callback; return () => undefined; },
                dispatchPageCommand: async command => command.method === 'Page.getFrameTree'
                    ? { frameTree: { frame: admission === 'bootstrap' ? frame
                        : { id: 'main', loaderId: 'original', url: 'https://browser.example.test/start' } } } : {},
            },
        });
        try {
            const opened = await adapter.dispatchCommand(externalOpenViewCommand());
            const events: unknown[] = [];
            adapter.subscribeBrowserEvents(event => events.push(event));
            if (admission === 'live') listener({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: { frame } });
            listener({ method: 'Page.frameStoppedLoading', sessionId: 'cdp_session_secret', params: { frameId: 'main' } });
            expect(adapter.getNavigationState({ browserSessionId: 'browser_session_1', viewId: 'view_1' }))
                .toMatchObject({ currentUrl: failedUrl, loadingState: 'ready', navigationGeneration: admission === 'live' ? 1 : 0 });
            expect(events.at(-1)).toMatchObject({ kind: 'navigationStateChanged', currentUrl: failedUrl });
            if (admission === 'bootstrap') expect(opened).toMatchObject({ events: expect.arrayContaining([
                expect.objectContaining({ kind: 'navigationStateChanged', currentUrl: failedUrl }),
            ]) });
        } finally { adapter.dispose(); }
    });

    it.each([
        { completion: 'BackForwardCacheRestore', readyState: 'complete' },
        { completion: 'loadEventFired', readyState: 'complete' },
        { completion: 'navigatedWithinDocument', readyState: 'complete' },
        { completion: 'navigatedWithinDocument', readyState: 'loading' },
    ] as const)(
        'publishes current history after Back completes through $completion ($readyState) without frameStoppedLoading',
        async ({ completion, readyState }) => {
            let listener!: BrowserSidecarCdpEventSubscriber;
            let currentIndex = 2;
            const entries = ['a', 'b', 'c'].map((path, index) => ({
                id: index + 10, url: `https://browser.example.test/${path}`, title: `Page ${path}`,
            }));
            const adapter = createBrowserSidecarCdpControlAdapter({
                browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
                transport: {
                    ...createTransport(),
                    subscribeCdpEvents: callback => { listener = callback; return () => undefined; },
                    dispatchPageCommand: async command => {
                        if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
                            id: 'main', loaderId: 'document_c', url: entries[2]!.url,
                        } } };
                        if (command.method === 'Runtime.evaluate') return { result: { type: 'string', value: readyState } };
                        if (command.method === 'Page.getNavigationHistory') return { currentIndex, entries };
                        if (command.method === 'Page.navigateToHistoryEntry') {
                            currentIndex = 1;
                            if (completion === 'navigatedWithinDocument') {
                                listener({ method: 'Page.navigatedWithinDocument', sessionId: 'cdp_session_secret', params: {
                                    frameId: 'main', url: entries[1]!.url, navigationType: 'historyApi',
                                } });
                            } else {
                                listener({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: {
                                    frame: { id: 'main', loaderId: 'document_b', url: entries[1]!.url },
                                    type: completion === 'BackForwardCacheRestore' ? completion : 'Navigation',
                                } });
                                if (completion === 'loadEventFired') {
                                    listener({ method: 'Page.loadEventFired', sessionId: 'cdp_session_secret', params: { timestamp: 1 } });
                                }
                            }
                        }
                        return {};
                    },
                },
            });
            try {
                await adapter.dispatchCommand(externalOpenViewCommand());
                expect(adapter.getNavigationState({ browserSessionId: 'browser_session_1', viewId: 'view_1' }))
                    .toMatchObject({ loadingState: readyState === 'complete' ? 'ready' : 'loading', canGoForward: false });
                const events: unknown[] = [];
                adapter.subscribeBrowserEvents(event => events.push(event));
                expect(await adapter.dispatchCommand({ kind: 'goBack', commandId: 'back',
                    browserSessionId: 'browser_session_1', viewId: 'view_1' })).toMatchObject({ status: 'dispatched' });
                // Flush the native event's asynchronous history reply, without a second command or discovery refresh.
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(adapter.getNavigationState({ browserSessionId: 'browser_session_1', viewId: 'view_1' }))
                    .toMatchObject({ currentUrl: entries[1]!.url, loadingState: readyState === 'complete' ? 'ready' : 'loading', navigationGeneration: 1,
                        canGoBack: true, canGoForward: true });
                expect(events.at(-1)).toMatchObject({ kind: 'navigationStateChanged', currentUrl: entries[1]!.url,
                    loadingState: readyState === 'complete' ? 'ready' : 'loading', navigationGeneration: 1, canGoBack: true, canGoForward: true });
            } finally {
                adapter.dispose();
            }
        },
    );

    it('overlaps initial history with pending readiness after frame bootstrap', async () => {
        let releaseReadiness!: (value: unknown) => void;
        let releaseHistory!: (value: unknown) => void;
        const readiness = new Promise<unknown>(resolve => { releaseReadiness = resolve; });
        const history = new Promise<unknown>(resolve => { releaseHistory = resolve; });
        const methods: string[] = [];
        // CDP is the external Chromium boundary; observation and state publication stay real.
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: () => () => undefined,
                dispatchPageCommand: async command => {
                    methods.push(command.method);
                    if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
                        id: 'main', loaderId: 'initial', url: 'https://browser.example.test/start',
                    } } };
                    if (command.method === 'Runtime.evaluate') return readiness;
                    if (command.method === 'Page.getNavigationHistory') return history;
                    return {};
                },
            },
        });
        const command = externalOpenViewCommand();
        const opening = adapter.dispatchCommand(command);
        try {
            await vi.waitFor(() => expect(methods).toContain('Page.getNavigationHistory'));
            expect(methods.slice(0, 2)).toEqual(['Page.enable', 'Page.getFrameTree']);
            expect(adapter.getNavigationState(command)).toMatchObject({ loadingState: 'loading' });
        } finally {
            releaseReadiness({ result: { type: 'string', value: 'complete' } });
            releaseHistory({ currentIndex: 1, entries: [{ id: 1 }, { id: 2, title: 'Initial page' }, { id: 3 }] });
            const opened = BrowserCommandDispatchResultV1Schema.parse(await opening);
            expect(opened).toMatchObject({ status: 'dispatched', events: expect.arrayContaining([expect.objectContaining({
                kind: 'navigationStateChanged', loadingState: 'ready', title: 'Initial page', canGoBack: true, canGoForward: true,
            })]) });
            adapter.dispose();
        }
    });

    it.each(['readiness failure', 'history abort', 'retire on abort'] as const)(
        'settles a committed replacement after %s',
        async outcome => {
            const original = { targetId: 'original', sessionId: 'original-page' };
            const candidate = { targetId: 'candidate', sessionId: 'candidate-page' };
            const abort = new AbortController();
            let startQuery!: () => void;
            let failQuery!: (reason: unknown) => void;
            const entered = new Promise<void>(resolve => { startQuery = resolve; });
            const query = new Promise((_resolve, reject) => { failQuery = reject; });
            abort.signal.addEventListener('abort', () => failQuery(abort.signal.reason), { once: true });
            const transport = {
                ...createTransport({ openPage: vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(candidate),
                    dispatchPageCommand: async command => {
                        if (command.method === 'Page.getFrameTree') {
                            return { frameTree: { frame: { id: 'main', loaderId: 'document', url: 'https://browser.example.test/start' } } };
                        }
                        const method = outcome === 'history abort' ? 'Page.getNavigationHistory' : 'Runtime.evaluate';
                        if (command.targetId === candidate.targetId && command.method === method) {
                            startQuery();
                            return query;
                        }
                        return {};
                    },
                }),
                subscribeCdpEvents: () => () => undefined,
            };
            const open = externalOpenViewCommand();
            const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: open.browserSessionId, sidecarId: 'sidecar', transport });
            expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
            const retire = outcome === 'retire on abort';
            const opening = adapter.dispatchCommand({ ...open, commandId: 'candidate', ...(retire ? { retireOnAbort: true } : {}) },
                { signal: abort.signal });
            try {
                await entered;
                expect(adapter.resolvePageHandle(open)).toEqual(candidate);
                if (outcome === 'readiness failure') failQuery(new Error('Readiness unavailable'));
                else abort.abort();
                expect(await opening).toMatchObject({ status: retire ? 'failed' : 'dispatched' });
                expect(adapter.resolvePageHandle(open)).toEqual(retire ? null : candidate);
                expect(vi.mocked(transport.dispatchBrowserCommand).mock.calls
                    .flatMap(([command]) => command.method === 'Target.closeTarget' ? [command.params?.targetId] : []))
                    .toEqual(retire ? [original.targetId, candidate.targetId] : [original.targetId]);
            } finally {
                abort.abort();
                await opening;
                adapter.dispose();
            }
        },
    );

    it.each(['complete', 'loading'])('bootstraps a page whose initial load preceded event admission (%s)', async readyState => {
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: () => () => undefined,
                dispatchPageCommand: async command => {
                    if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
                        id: 'main', loaderId: 'initial', url: 'https://browser.example.test/start',
                    } } };
                    if (command.method === 'Runtime.evaluate') return { result: { type: 'string', value: readyState } };
                    return {};
                },
            },
        });
        const opened = BrowserCommandDispatchResultV1Schema.parse(await adapter.dispatchCommand(externalOpenViewCommand()));
        expect(opened).toMatchObject({ status: 'dispatched', events: expect.arrayContaining([expect.objectContaining({
            kind: 'navigationStateChanged', loadingState: readyState === 'complete' ? 'ready' : 'loading', navigationGeneration: 0,
        })]) });
        adapter.dispose();
    });

    it.each(['', 'about:blank'])('keeps a new HTTP view loading for an initial document with URL %j', async initialUrl => {
        let listener!: BrowserSidecarCdpEventSubscriber;
        const view = { browserSessionId: 'browser_session_1', viewId: 'view_1' };
        const url = 'https://browser.example.test/start';
        const adapter = createBrowserSidecarCdpControlAdapter({
            browserSessionId: view.browserSessionId, sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: callback => { listener = callback; return () => undefined; },
                dispatchPageCommand: async command => {
                    if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
                        id: 'main', loaderId: 'blank', url: initialUrl,
                    } } };
                    if (command.method === 'Runtime.evaluate') return { result: { value: 'complete' } };
                    return {};
                },
            },
        });
        try {
            expect(await adapter.dispatchCommand(externalOpenViewCommand())).toMatchObject({ status: 'dispatched' });
            expect(adapter.getNavigationState(view)).toMatchObject({ loadingState: 'loading', navigationGeneration: 0 });
            listener({ method: 'Page.loadEventFired', sessionId: 'cdp_session_secret' });
            expect(adapter.getNavigationState(view)).toMatchObject({ loadingState: 'loading', navigationGeneration: 0 });

            listener({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret',
                params: { frame: { id: 'main', loaderId: 'document', url } } });
            listener({ method: 'Page.frameStoppedLoading', sessionId: 'cdp_session_secret', params: { frameId: 'main' } });
            expect(adapter.getNavigationState(view)).toMatchObject({ loadingState: 'ready', navigationGeneration: 0, currentUrl: url });
        } finally { adapter.dispose(); }
    });

    it.each([
        { outcome: 'attachment', errorDocument: false, closes: true, navigationGeneration: 0 },
        { outcome: 'HTTP 204', errorDocument: false, closes: false, navigationGeneration: 0 },
        { outcome: 'closed connection', errorDocument: true, closes: false, navigationGeneration: 1 },
    ])('settles the initial navigation after $outcome', async ({ errorDocument, closes, navigationGeneration }) => {
        let listener!: BrowserSidecarCdpEventSubscriber;
        const open = externalOpenViewCommand();
        if (open.target.kind !== 'externalUrl') throw new Error('Expected the external URL fixture');
        const url = open.target.url;
        const adapter = createBrowserSidecarCdpControlAdapter({
            browserSessionId: open.browserSessionId, sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: callback => { listener = callback; return () => undefined; },
                dispatchPageCommand: async command => {
                    if (command.method === 'Page.getFrameTree') {
                        listener({ method: 'Page.frameStartedNavigating', sessionId: 'cdp_session_secret',
                            params: { frameId: 'main', loaderId: 'attempt', url } });
                        return { frameTree: { frame: { id: 'main', loaderId: 'blank', url: '' } } };
                    }
                    if (command.method === 'Runtime.evaluate') return { result: { value: 'complete' } };
                    return {};
                },
            },
        });
        try {
            expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
            expect(adapter.getNavigationState(open)).toMatchObject({ loadingState: 'loading', navigationGeneration: 0 });

            if (errorDocument) {
                listener({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: {
                    frame: { id: 'main', loaderId: 'attempt', url: 'chrome-error://chromewebdata/', unreachableUrl: url },
                } });
                listener({ method: 'Page.loadEventFired', sessionId: 'cdp_session_secret', params: { timestamp: 1 } });
            }
            listener({ method: 'Page.frameStoppedLoading', sessionId: 'cdp_session_secret', params: { frameId: 'main' } });
            expect(adapter.getNavigationState(open)).toMatchObject({ loadingState: 'ready', navigationGeneration, currentUrl: url });

            if (closes) {
                listener({ method: 'Page.downloadWillBegin', sessionId: 'cdp_session_secret', params: { frameId: 'main', url } });
                listener({ method: 'Target.targetDestroyed', params: { targetId: 'cdp_target_secret' } });
                expect(adapter.getNavigationState(open)).toBeNull();
                expect(adapter.ownsView(open)).toBe(false);
            }
        } finally { adapter.dispose(); }
    });

    it('settles an initial navigation aborted before event admission', async () => {
        const open = externalOpenViewCommand();
        const adapter = createBrowserSidecarCdpControlAdapter({
            browserSessionId: open.browserSessionId, sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: () => () => undefined,
                openPage: async () => ({ targetId: 'target', sessionId: 'page', initialNavigationAborted: true }),
                dispatchPageCommand: async command => command.method === 'Page.getFrameTree'
                    ? { frameTree: { frame: { id: 'main', loaderId: 'blank', url: 'about:blank' } } }
                    : {},
            },
        });
        try {
            expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
            expect(adapter.getNavigationState(open)).toMatchObject({ loadingState: 'ready', navigationGeneration: 0 });
        } finally { adapter.dispose(); }
    });

    it('does not mark a newly navigated document ready from an earlier readiness reply', async () => {
        let listener!: BrowserSidecarCdpEventSubscriber;
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: callback => { listener = callback; return () => undefined; },
                dispatchPageCommand: async command => {
                    if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
                        id: 'main', loaderId: 'initial', url: 'https://browser.example.test/start',
                    } } };
                    if (command.method === 'Runtime.evaluate') {
                        listener({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: { frame: {
                            id: 'main', loaderId: 'redirect', url: 'https://redirect.test/',
                        } } });
                        return { result: { type: 'string', value: 'complete' } };
                    }
                    return {};
                },
            },
        });
        await adapter.dispatchCommand(externalOpenViewCommand());
        expect(adapter.getNavigationState({ browserSessionId: 'browser_session_1', viewId: 'view_1' }))
            .toMatchObject({ loadingState: 'loading', currentUrl: 'https://redirect.test/', navigationGeneration: 1 });
        adapter.dispose();
    });
    it('does not regress a committed redirect when the bootstrap frame tree replies late', async () => {
        let listener!: BrowserSidecarCdpEventSubscriber;
        let releaseTree!: (tree: unknown) => void;
        let entered!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1',
            transport: { ...createTransport(), subscribeCdpEvents: callback => { listener = callback; return () => undefined; },
                dispatchPageCommand: async command => {
                    if (command.method === 'Page.getFrameTree') { entered(); return new Promise(resolve => { releaseTree = resolve; }); }
                    return {};
                },
            },
        });
        const opening = adapter.dispatchCommand(externalOpenViewCommand());
        await started;
        listener({ method: 'Page.frameNavigated', sessionId: 'cdp_session_secret', params: { frame: { id: 'main', loaderId: 'redirect', url: 'https://redirect.test/' } } });
        releaseTree({ frameTree: { frame: { id: 'main', loaderId: 'initial', url: 'https://browser.example.test/start' } } });
        expect(await opening).toMatchObject({ status: 'dispatched' });
        expect(adapter.getNavigationState({ browserSessionId: 'browser_session_1', viewId: 'view_1' }))
            .toMatchObject({ currentUrl: 'https://redirect.test/', navigationGeneration: 0 });
    });
    it('closes the native page without publishing a binding when first-open bootstrap fails', async () => {
        const transport = { ...createTransport(), subscribeCdpEvents: () => () => undefined,
            dispatchPageCommand: async () => { throw new Error('CDP disconnected during bootstrap'); },
        };
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1', transport });
        const lifecycle: SidecarViewLifecycleEvent[] = [];
        adapter.subscribeViewLifecycle(event => lifecycle.push(event));
        expect(await adapter.dispatchCommand(externalOpenViewCommand())).toMatchObject({ status: 'failed' });
        expect(adapter.ownsView({ browserSessionId: 'browser_session_1', viewId: 'view_1' })).toBe(false);
        expect(lifecycle).toEqual([]);
        expect(transport.dispatchBrowserCommand).toHaveBeenCalledWith({ method: 'Target.closeTarget', params: { targetId: 'cdp_target_secret' } });
    });
    it('emits view-binding lifecycle on openView/closeView for diagnostics subscribers', async () => {
        const mod = await loadControlAdapter();

        expect(mod?.createBrowserSidecarCdpControlAdapter).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpControlAdapter) return;

        const adapter = mod.createBrowserSidecarCdpControlAdapter({
            browserSessionId: 'browser_session_1',
            sidecarId: 'sidecar_1',
            transport: createTransport(),
        });

        const events: SidecarViewLifecycleEvent[] = [];
        const unsubscribe = adapter.subscribeViewLifecycle((event) => {
            events.push(event);
        });

        await adapter.dispatchCommand(externalOpenViewCommand());
        await adapter.dispatchCommand({
            kind: 'closeView',
            commandId: 'command_close',
            browserSessionId: 'browser_session_1',
            viewId: 'view_1',
        });

        expect(events).toEqual([
            { type: 'bound', browserSessionId: 'browser_session_1', viewId: 'view_1' },
            { type: 'unbound', browserSessionId: 'browser_session_1', viewId: 'view_1', sourceDestroyed: true },
        ]);

        unsubscribe();
        await adapter.dispatchCommand(externalOpenViewCommand({ viewId: 'view_2' }));
        expect(events).toHaveLength(2);
    });

    it('binds BrowserCommandV1 results while dispatching backed view commands through CDP transport', async () => {
        const mod = await loadControlAdapter();

        expect(mod?.createBrowserSidecarCdpControlAdapter).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpControlAdapter) return;

        const transport = createTransport();
        const adapter = mod.createBrowserSidecarCdpControlAdapter({
            browserSessionId: 'browser_session_1',
            sidecarId: 'sidecar_1',
            transport,
        });

        await expect(adapter.dispatchCommand(externalOpenViewCommand())).resolves.toMatchObject({
            v: 1,
            commandId: 'command_open',
            status: 'dispatched',
            adapterKind: 'chromiumSidecar',
        });
        expect(adapter.ownsView({ browserSessionId: 'browser_session_1', viewId: 'view_1' })).toBe(true);

        const commands: BrowserCommandV1[] = [
            navigateCommand(),
            { kind: 'focusView', commandId: 'command_focus', browserSessionId: 'browser_session_1', viewId: 'view_1' },
            { kind: 'reload', commandId: 'command_reload', browserSessionId: 'browser_session_1', viewId: 'view_1' },
            { kind: 'goBack', commandId: 'command_back', browserSessionId: 'browser_session_1', viewId: 'view_1' },
            { kind: 'goForward', commandId: 'command_forward', browserSessionId: 'browser_session_1', viewId: 'view_1' },
            { kind: 'stop', commandId: 'command_stop', browserSessionId: 'browser_session_1', viewId: 'view_1' },
            { kind: 'closeView', commandId: 'command_close', browserSessionId: 'browser_session_1', viewId: 'view_1' },
        ];
        const results: unknown[] = [];
        for (const command of commands) {
            const result = await adapter.dispatchCommand(command);
            results.push(result);
            expect(result).toMatchObject({
                v: 1,
                commandId: command.commandId,
                status: 'dispatched',
                adapterKind: 'chromiumSidecar',
            });
            expect(BrowserCommandDispatchResultV1Schema.safeParse(result).success).toBe(true);
        }

        expect(transport.openPage).toHaveBeenCalledWith({
            url: 'https://browser.example.test/start',
            focus: true,
        });
        expect(vi.mocked(transport.dispatchPageCommand).mock.calls.map(([input]) => input.method)).toEqual([
            'Page.navigate',
            'Page.reload',
            'Page.getNavigationHistory',
            'Page.navigateToHistoryEntry',
            'Page.getNavigationHistory',
            'Page.navigateToHistoryEntry',
            'Page.stopLoading',
        ]);
        expect(vi.mocked(transport.dispatchBrowserCommand).mock.calls.map(([input]) => input.method)).toEqual([
            'Target.activateTarget',
            'Target.closeTarget',
        ]);
        expect(adapter.ownsView({ browserSessionId: 'browser_session_1', viewId: 'view_1' })).toBe(false);
        expect(JSON.stringify(results)).not.toContain('cdp_target_secret');
        expect(JSON.stringify(results)).not.toContain('cdp_session_secret');
        expect(JSON.stringify(results)).not.toContain('debugger');
    });

    it('fails closed for unsupported session lifecycle and stale or unowned views', async () => {
        const mod = await loadControlAdapter();

        expect(mod?.createBrowserSidecarCdpControlAdapter).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpControlAdapter) return;

        const transport = createTransport();
        const adapter = mod.createBrowserSidecarCdpControlAdapter({
            browserSessionId: 'browser_session_1',
            sidecarId: 'sidecar_1',
            transport,
        });

        await expect(adapter.dispatchCommand(navigateCommand({ viewId: 'stale_view' }))).resolves.toMatchObject({
            v: 1,
            commandId: 'command_navigate',
            status: 'failed',
            adapterKind: 'chromiumSidecar',
            error: { code: 'view_not_found' },
        });
        expect(adapter.supportsOpenView({
            ...externalOpenViewCommand({ commandId: 'command_local_preview', viewId: 'view_local_preview' }),
            target: {
                kind: 'localServicePreview',
                targetId: 'preview_1',
                sessionId: 'session_1',
                machineId: 'machine_1',
            },
        })).toBe(false);
        expect(transport.openPage).not.toHaveBeenCalled();
        expect(transport.dispatchPageCommand).not.toHaveBeenCalled();
        expect(transport.dispatchBrowserCommand).not.toHaveBeenCalled();
    });

    it('normalizes CDP transport failures to typed Browser command dispatch failures without leaking debugger details', async () => {
        const mod = await loadControlAdapter();

        expect(mod?.createBrowserSidecarCdpControlAdapter).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpControlAdapter) return;

        const transport = createTransport({
            dispatchPageCommand: vi.fn(async () => {
                throw new Error('CDP failed at ws://127.0.0.1/devtools/page/cdp_target_secret with cdp_session_secret');
            }),
        });
        const adapter = mod.createBrowserSidecarCdpControlAdapter({
            browserSessionId: 'browser_session_1',
            sidecarId: 'sidecar_1',
            transport,
        });

        await adapter.dispatchCommand(externalOpenViewCommand());
        const result = await adapter.dispatchCommand(navigateCommand());

        expect(result).toMatchObject({
            v: 1,
            commandId: 'command_navigate',
            status: 'failed',
            adapterKind: 'chromiumSidecar',
            error: { code: 'adapter_unavailable' },
        });
        expect(BrowserCommandDispatchResultV1Schema.safeParse(result).success).toBe(true);
        expect(JSON.stringify(result)).not.toContain('ws://127.0.0.1');
        expect(JSON.stringify(result)).not.toContain('cdp_target_secret');
        expect(JSON.stringify(result)).not.toContain('cdp_session_secret');
    });
});
