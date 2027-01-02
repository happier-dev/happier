import { PassThrough, Writable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor } from '@happier-dev/protocol/actions';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { WorkflowActionLeafV1, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { readWorkflowTestOutcomeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { createWorkflowCoordinator } from '../../workflows/coordinator';
import { buildWorkflowActionContext } from '../../workflows/workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore } from '../../workflows/workflowCoordinator.testkit';
import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { connectBrowserSidecarCdpTransport, createBrowserSidecarCdpTransport } from './cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from './controlAdapter';
import type { BrowserSidecarCdpPipe } from './cdpTransport';

type CdpJsonClient = Parameters<typeof createBrowserSidecarCdpTransport>[0]['client'];

type CdpPageHandle = Readonly<{
    targetId: string;
    sessionId?: string;
}>;

type CdpTransport = Readonly<{
    openPage(input: Readonly<{ url: string; focus: boolean }>): Promise<CdpPageHandle>;
    dispatchPageCommand(input: CdpPageHandle & Readonly<{
        method: string;
        params?: Record<string, unknown>;
    }>): Promise<unknown>;
    dispatchBrowserCommand(input: Readonly<{
        method: string;
        params?: Record<string, unknown>;
        deadlineMs?: number;
        signal?: AbortSignal;
    }>): Promise<unknown>;
    subscribeCdpEvents(listener: (notification: Readonly<{
        method: string;
        params?: Record<string, unknown>;
        sessionId?: string;
    }>) => void): () => void;
    dispose(): void;
}>;

type CdpTransportModule = Readonly<{
    createBrowserSidecarCdpTransport?: (input: Readonly<{
        client: CdpJsonClient;
    }>) => CdpTransport;
    connectBrowserSidecarCdpTransport?: (input: Readonly<{
        pipe: BrowserSidecarCdpPipe;
        signal?: AbortSignal;
    }>) => Promise<CdpTransport>;
}>;

type SentMessage = Record<string, unknown> & Readonly<{ id: number; method: string }>;

async function loadTransportModule(): Promise<CdpTransportModule | null> {
    return import('./cdpTransport') as Promise<CdpTransportModule | null>;
}

function createFakeJsonClient(reply?: (message: SentMessage) => Record<string, unknown> | undefined): {
    readonly client: CdpJsonClient;
    readonly sent: readonly SentMessage[];
    emit(message: unknown): void;
    close(error?: Error): void;
} {
    const listeners = new Set<(message: unknown) => void | Promise<void>>();
    const sent: SentMessage[] = [];
    let settleClosed: (() => void) | null = null;
    let rejectClosed: ((error: Error) => void) | null = null;
    const closed = new Promise<void>((resolve, reject) => {
        settleClosed = resolve;
        rejectClosed = reject;
    });
    closed.catch(() => undefined);

    return {
        client: {
            closed,
            subscribe(listener) {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            async sendJson(message) {
                const command = message as SentMessage;
                sent.push(command);
                const result = reply?.(command);
                if (result !== undefined) {
                    for (const listener of [...listeners]) await listener({ id: command.id, result });
                }
            },
        },
        sent,
        emit(message) {
            for (const listener of [...listeners]) {
                void listener(message);
            }
        },
        close(error) {
            if (error) {
                rejectClosed?.(error);
            } else {
                settleClosed?.();
            }
        },
    };
}

async function waitForSent(sent: readonly SentMessage[], count: number): Promise<void> {
    await expect.poll(() => sent.length).toBe(count);
}

function responseFor(message: SentMessage, result: unknown): Readonly<{ id: number; result: unknown }> {
    return { id: message.id, result };
}

function createWebsiteViewFixture(
    interrupt?: (method: string, pageNumber: number) => void,
    navigation?: { reply?: Record<string, unknown>; loading?: true; downloadEvent?: true },
) {
    const nativePages = new Set<string>();
    let pageNumber = 0;
    // Chromium's JSON-RPC is the boundary. Track target lifetime separately from the adapter's binding.
    const chromium = createFakeJsonClient(message => {
        switch (message.method) {
            case 'Target.createTarget': {
                const targetId = `page-${++pageNumber}`;
                nativePages.add(targetId);
                interrupt?.(message.method, pageNumber);
                return { targetId };
            }
            case 'Target.attachToTarget':
                interrupt?.(message.method, pageNumber);
                return { sessionId: `session-${pageNumber}` };
            case 'Target.setDiscoverTargets':
                interrupt?.(message.method, pageNumber);
                return {};
            case 'Target.closeTarget': {
                const targetId = (message.params as { targetId: string }).targetId;
                return { success: nativePages.delete(targetId) };
            }
            case 'Page.getFrameTree':
                return { frameTree: { frame: { id: 'main-frame', loaderId: 'website-loader', url: 'https://website.example.test/' } } };
            case 'Page.navigate':
                if (navigation?.downloadEvent) chromium.emit({ method: 'Page.downloadWillBegin',
                    sessionId: message.sessionId, params: { frameId: 'main-frame' } });
                return navigation ? navigation.reply : {};
            case 'Runtime.evaluate':
                return { result: { value: navigation?.loading ? 'loading' : 'complete' } };
            default:
                return {};
        }
    });
    const transport = createBrowserSidecarCdpTransport({ client: chromium.client });
    const view = { browserSessionId: 'session', viewId: 'website-source' };
    const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: view.browserSessionId, sidecarId: 'sidecar', transport });
    const open = { ...view, kind: 'openView' as const, commandId: 'website-open', platform: 'web' as const, focus: false,
        target: { kind: 'externalUrl' as const, targetId: view.viewId, url: 'https://website.example.test/' } };
    return { nativePages, view, open, adapter, dispose() { adapter.dispose(); transport.dispose(); } };
}

describe('Browser sidecar Website view native page cleanup', () => {
    it('retires the replaced page on extraction retry and leaves only the stopped, ready view until close', async () => {
        const { nativePages, view, open, adapter, dispose } = createWebsiteViewFixture();
        try {
            expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
            expect(await adapter.dispatchCommand({ ...open, commandId: 'website-retry' }))
                .toMatchObject({ status: 'dispatched', events: expect.arrayContaining([
                    expect.objectContaining({ kind: 'navigationStateChanged', loadingState: 'ready' }),
                ]) });
            expect([...nativePages]).toEqual(['page-2']);

            expect(await adapter.dispatchCommand({ ...view, kind: 'stop', commandId: 'website-stop' }))
                .toMatchObject({ status: 'dispatched' });
            expect(adapter.resolvePageHandle(view)).toMatchObject({ targetId: 'page-2' });
            expect([...nativePages]).toEqual(['page-2']);

            expect(await adapter.dispatchCommand({ ...view, kind: 'closeView', commandId: 'website-close' }))
                .toMatchObject({ status: 'dispatched' });
            expect(nativePages.size).toBe(0);
        } finally {
            dispose();
        }
    });

    it.each(['Target.createTarget', 'Target.attachToTarget', 'Target.setDiscoverTargets'])(
        'leaves no abandoned page when replacement is cancelled during %s', async method => {
            const controller = new AbortController();
            const { nativePages, view, open, adapter, dispose } = createWebsiteViewFixture((pending, pageNumber) => {
                if (pending === method && pageNumber === 2) controller.abort();
            });
            try {
                expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
                expect(await adapter.dispatchCommand({ ...open, commandId: 'website-cancelled' }, { signal: controller.signal }))
                    .toMatchObject({ status: 'failed', completion: 'unknown', error: { code: 'request_aborted' } });
                expect(adapter.resolvePageHandle(view)).toMatchObject({ targetId: 'page-1' });
                expect([...nativePages]).toEqual(['page-1']);
                expect(await adapter.dispatchCommand({ ...view, kind: 'closeView', commandId: 'website-close' }))
                    .toMatchObject({ status: 'dispatched' });
                expect(nativePages.size).toBe(0);
            } finally {
                dispose();
            }
        },
    );
});

describe('Browser sidecar Workflow navigation', () => {
    it.each([
        { errorText: 'net::ERR_ABORTED' },
        { isDownload: true },
        { isDownload: true, errorText: 'net::ERR_ABORTED' },
    ])('accepts an aborted or download first open and reports the same reply on navigate (%j)', async reply => {
        const { open, view, adapter, dispose } = createWebsiteViewFixture(undefined, { reply });
        const scope = { workflowAction: true } as const;
        try {
            expect(await adapter.dispatchCommand(open, scope)).toMatchObject({ status: 'dispatched' });
            await expect(adapter.dispatchCommand({ ...view, kind: 'navigate', commandId: 'next',
                url: open.target.url }, scope)).resolves.toMatchObject({
                status: 'failed', error: { navigationFailure: 'errorText' in reply
                    ? { kind: 'network', errorText: reply.errorText } : { kind: 'download' } },
            });
        } finally {
            dispose();
        }
    });

    it('keeps the download reason when Chromium emits it before the navigate reply', async () => {
        const { open, view, adapter, dispose } = createWebsiteViewFixture(undefined, { downloadEvent: true });
        try {
            expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
            await expect(adapter.dispatchCommand({ ...view, kind: 'navigate', commandId: 'download',
                url: open.target.url }, { workflowAction: true })).resolves.toMatchObject({
                status: 'failed', completion: 'known', error: { navigationFailure: { kind: 'download' } },
            });
        } finally {
            dispose();
        }
    });

    it('keeps a loading first open successful when only the Action context has a deadline', async () => {
        const { open, adapter, dispose } = createWebsiteViewFixture(undefined, { reply: {}, loading: true });
        const broker = createBrowserDaemonControlBroker();
        broker.registerAdapter(adapter);
        const context = {
            deadlineAtMs: Date.now() - 1,
            actionCaller: { kind: 'workflowRun', runId: 'run',
                authorization: { admittedPermissionCeiling: 'safe-yolo', principal: { kind: 'host' } } },
        } as const;
        try {
            await expect(createBrowserDaemonControlRoutes({ broker }).dispatchCommand(open, context))
                .resolves.toMatchObject({ status: 'dispatched', events: expect.arrayContaining([
                    expect.objectContaining({ kind: 'navigationStateChanged', loadingState: 'loading' }),
                ]) });
        } finally {
            dispose();
        }
    });

    it('keeps the raw refusal and retires the failed first-open target', async () => {
        const errorText = 'net::ERR_CONNECTION_REFUSED';
        const { open, view, nativePages, adapter, dispose } = createWebsiteViewFixture(undefined, { reply: { errorText } });
        const failure = { status: 'failed', error: { navigationFailure: { kind: 'network', errorText } } };
        try {
            expect(await adapter.dispatchCommand(open, { workflowAction: true })).toMatchObject(failure);
            expect(nativePages.size).toBe(0);
            expect(adapter.resolvePageHandle(view)).toBeNull();
            expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
            await expect(adapter.dispatchCommand({ ...view, kind: 'navigate', commandId: 'next',
                url: open.target.url }, { workflowAction: true })).resolves.toMatchObject(failure);
        } finally {
            dispose();
        }
    });

    it('keeps an existing sidecar navigate deadline failure and records its reason', async () => {
        vi.useFakeTimers();
        const { open, view, adapter, dispose } = createWebsiteViewFixture(undefined, {});
        try {
            expect(await adapter.dispatchCommand(open)).toMatchObject({ status: 'dispatched' });
            const navigation = adapter.dispatchCommand({ ...view, kind: 'navigate', commandId: 'next',
                url: open.target.url }, { workflowAction: true, deadlineMs: Date.now() + 1000 });
            await vi.advanceTimersByTimeAsync(1000);
            expect(await navigation).toMatchObject({ status: 'failed', completion: 'unknown',
                error: { navigationFailure: { kind: 'timeout' } } });
        } finally {
            dispose();
            vi.useRealTimers();
        }
    });
});

function startCdpPipeServer(onMessage: (message: Record<string, unknown>) => unknown | string) {
    const readable = new PassThrough();
    const writable = new PassThrough();
    let pending = Buffer.alloc(0);
    writable.on('data', (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        for (;;) {
            const end = pending.indexOf(0);
            if (end < 0) return;
            const message = JSON.parse(pending.subarray(0, end).toString('utf8')) as Record<string, unknown>;
            pending = pending.subarray(end + 1);
            const response = onMessage(message);
            for (const frame of Array.isArray(response) ? response : [response]) {
                if (frame !== undefined) readable.write(Buffer.from(`${typeof frame === 'string' ? frame : JSON.stringify(frame)}\0`));
            }
        }
    });
    return {
        pipe: { readable, writable },
        close() { readable.destroy(); writable.destroy(); },
    };
}

describe('browser sidecar CDP JSON-RPC transport', () => {
    it('decodes fragmented and coalesced NUL frames including split UTF-8 across browser and page sessions', async () => {
        const readable = new PassThrough();
        const sent: SentMessage[] = [];
        const writable = new Writable({ write(chunk: Buffer, _encoding, callback) {
            sent.push(JSON.parse(chunk.subarray(0, -1).toString('utf8')) as SentMessage);
            callback();
        } });
        const transport = await connectBrowserSidecarCdpTransport({ pipe: { readable, writable } });
        try {
            const events: unknown[] = [];
            transport.subscribeCdpEvents(event => events.push(event));
            const browser = transport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
            const page = transport.dispatchPageCommand({ targetId: 'target', sessionId: 'page', method: 'Runtime.evaluate' });
            await waitForSent(sent, 2);
            expect(sent[1]).toMatchObject({ sessionId: 'page' });
            const event = { method: 'Runtime.consoleAPICalled', sessionId: 'page', params: { text: '雪🙂' } };
            const bytes = Buffer.from(`${JSON.stringify(event)}\0${JSON.stringify(responseFor(sent[1], { value: '雪🙂' }))}\0${JSON.stringify(responseFor(sent[0], { product: 'Chrome/Test' }))}\0`);
            const split = bytes.indexOf(Buffer.from('雪')) + 1;
            readable.write(bytes.subarray(0, split));
            expect(events).toEqual([]);
            readable.write(bytes.subarray(split, split + 1));
            readable.write(bytes.subarray(split + 1));
            await expect(browser).resolves.toEqual({ product: 'Chrome/Test' });
            await expect(page).resolves.toEqual({ value: '雪🙂' });
            expect(events).toEqual([event]);
        } finally { transport.dispose(); }
        expect(readable.destroyed).toBe(true);
        expect(writable.destroyed).toBe(true);
    });

    it('keeps correlated replies working while pipe writes are backpressured', async () => {
        const readable = new PassThrough();
        let releaseWrite: (() => void) | undefined;
        const writable = new Writable({ highWaterMark: 1, write(chunk: Buffer, _encoding, callback) {
            const command = JSON.parse(chunk.subarray(0, -1).toString('utf8')) as SentMessage;
            readable.write(Buffer.from(`${JSON.stringify(responseFor(command, { method: command.method }))}\0`));
            releaseWrite = callback;
        } });
        const transport = await connectBrowserSidecarCdpTransport({ pipe: { readable, writable } });
        try {
            const first = transport.dispatchBrowserCommand({ method: 'First' });
            await expect(first).resolves.toEqual({ method: 'First' });
            expect(writable.writableNeedDrain).toBe(true);
            const second = transport.dispatchBrowserCommand({ method: 'Second' });
            releaseWrite?.();
            await expect(second).resolves.toEqual({ method: 'Second' });
            releaseWrite?.();
        } finally { transport.dispose(); }
    });

    it.each(['eof', 'readError', 'writeError'] as const)('settles issued commands privately when the pipe ends with %s', async failure => {
        const readable = new PassThrough();
        const writable = new PassThrough();
        const transport = await connectBrowserSidecarCdpTransport({ pipe: { readable, writable } });
        try {
            const issued = transport.dispatchBrowserCommand({ method: 'Input.insertText' });
            const result = expect(issued).rejects.toMatchObject({ code: 'cdp_transport_closed', dispatchStatus: 'unknown' });
            await expect.poll(() => writable.readableLength).toBeGreaterThan(0);
            if (failure === 'eof') readable.end();
            else (failure === 'readError' ? readable : writable).destroy(new Error('private-pipe-payload'));
            await result;
            await expect(issued).rejects.not.toThrow(/private-pipe-payload/);
            await expect(transport.dispatchBrowserCommand({ method: 'Browser.getVersion' }))
                .rejects.toMatchObject({ dispatchStatus: 'not_dispatched' });
        } finally { transport.dispose(); }
    });

    it('sends nothing on preflight cancellation and preserves unknown effects when an issued pipe command is canceled', async () => {
        const readable = new PassThrough();
        const writable = new PassThrough();
        const transport = await connectBrowserSidecarCdpTransport({ pipe: { readable, writable } });
        try {
            const preflight = new AbortController();
            preflight.abort();
            await expect(transport.dispatchBrowserCommand({ method: 'Input.insertText', signal: preflight.signal }))
                .rejects.toMatchObject({ name: 'AbortError', dispatchStatus: 'not_dispatched' });
            expect(writable.readableLength).toBe(0);
            const cancellation = new AbortController();
            const issued = transport.dispatchBrowserCommand({ method: 'Input.insertText', signal: cancellation.signal });
            const result = expect(issued).rejects.toMatchObject({ name: 'AbortError', dispatchStatus: 'unknown' });
            await expect.poll(() => writable.readableLength).toBeGreaterThan(0);
            const command = JSON.parse(writable.read().toString('utf8').replace(/\0$/, '')) as SentMessage;
            cancellation.abort();
            await result;
            readable.write(Buffer.from(`${JSON.stringify(responseFor(command, {}))}\0`));
            expect(writable.readableLength).toBe(0);
            const healthy = transport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
            await expect.poll(() => writable.readableLength).toBeGreaterThan(0);
            const next = JSON.parse(writable.read().toString('utf8').replace(/\0$/, '')) as SentMessage;
            readable.write(Buffer.from(`${JSON.stringify(responseFor(next, { product: 'healthy' }))}\0`));
            await expect(healthy).resolves.toEqual({ product: 'healthy' });
        } finally { transport.dispose(); }
    });

    it('closes the owned pipe on connection-lifetime cancellation and never retries an issued effect', async () => {
        const readable = new PassThrough();
        const writable = new PassThrough();
        const cancellation = new AbortController();
        const transport = await connectBrowserSidecarCdpTransport({ pipe: { readable, writable }, signal: cancellation.signal });
        try {
            const issued = transport.dispatchBrowserCommand({ method: 'Input.insertText' });
            const result = expect(issued).rejects.toMatchObject({ dispatchStatus: 'unknown' });
            await expect.poll(() => writable.readableLength).toBeGreaterThan(0);
            writable.read();
            cancellation.abort();
            await result;
            expect(readable.destroyed).toBe(true);
            expect(writable.destroyed).toBe(true);
            await expect(transport.dispatchBrowserCommand({ method: 'Input.insertText' }))
                .rejects.toMatchObject({ dispatchStatus: 'not_dispatched' });
            expect(writable.readableLength).toBe(0);
        } finally { transport.dispose(); }
    });

    it('creates popup documents in the background while options keep ordinary page focus', async () => {
        const fake = createFakeJsonClient(command => command.method === 'Target.createTarget'
            ? { targetId: 'target' } : command.method === 'Target.attachToTarget'
                ? { sessionId: 'page' } : {});
        const transport = createBrowserSidecarCdpTransport({ client: fake.client });
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser', sidecarId: 'sidecar', transport });
        const extension = { id: 'a'.repeat(32), name: 'Fixture', version: '1.0', enabled: true,
            source: { kind: 'unpacked' as const, directory: '/original' }, directory: '/owned',
            permissions: [], hostPermissions: [], actionPopup: 'popup.html', optionsPage: 'options.html' };
        try {
            for (const kind of ['actionPopup', 'optionsPage'] as const) {
                expect(await adapter.extensions.openView({ commandId: kind, browserSessionId: 'browser', viewId: kind,
                    profileId: 'profile', extension, kind })).toMatchObject({ status: 'dispatched' });
            }
            expect(fake.sent.filter(command => command.method === 'Target.createTarget').map(command => command.params)).toEqual([
                { url: `chrome-extension://${extension.id}/popup.html`, background: true },
                { url: `chrome-extension://${extension.id}/options.html` },
            ]);
        } finally { adapter.dispose(); transport.dispose(); }
    });

    it('drains issued navigation acknowledgements on cancellation and honors the containing deadline without closing unrelated requests', async () => {
        vi.useFakeTimers();
        const fake = createFakeJsonClient(command => {
            if (command.method === 'Target.createTarget') return { targetId: 'target_1' };
            if (command.method === 'Target.attachToTarget') return { sessionId: 'session_1' };
            if (command.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame_1', loaderId: 'loader_1', url: 'https://example.test' } } };
            if (command.method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ id: 1, url: 'https://example.test', title: 'Fixture' }] };
            if (command.method === 'Page.navigate') return undefined;
            if (command.method === 'Browser.getVersion') return { product: 'healthy' };
            return {};
        });
        const transport = createBrowserSidecarCdpTransport({ client: fake.client });
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser_session_1', sidecarId: 'sidecar_1', transport });
        try {
            const opened = adapter.dispatchCommand({ kind: 'openView', commandId: 'open', browserSessionId: 'browser_session_1', viewId: 'view_1', platform: 'web', focus: false,
                target: { kind: 'externalUrl', targetId: 'external', url: 'https://example.test' } });
            await opened;
            const automation = createBrowserAutomationCdpAdapter({ transport: createControlAdapterAutomationTransport({ adapter }) });
            const controller = new AbortController();
            let cancelledResult: unknown;
            const cancelled = automation.execute({ v: 1, automationRequestId: 'cancel', browserSessionId: 'browser_session_1', viewId: 'view_1', navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'agent_1' }, actionKind: 'navigate', payload: { url: 'https://example.test/cancel' }, timeoutMs: 10_000 }, { deadlineMs: Date.now() + 10_000, signal: controller.signal })
                .then(result => { cancelledResult = result; });
            await vi.advanceTimersByTimeAsync(0);
            const heldNavigation = fake.sent.find(command => command.method === 'Page.navigate');
            expect(heldNavigation).toBeDefined();
            controller.abort();
            await vi.advanceTimersByTimeAsync(0);
            expect(cancelledResult).toBeUndefined();
            await expect(transport.dispatchBrowserCommand({ method: 'Browser.getVersion' })).resolves.toEqual({ product: 'healthy' });
            fake.emit(responseFor(heldNavigation!, {}));
            await cancelled;
            // Chromium confirmed the stop and answered the navigation, so nothing is still under way.
            expect(cancelledResult).toMatchObject({ status: 'canceled', errorCode: 'user_canceled', interruptionCompletion: 'stopped' });
            let navigationResult: unknown;
            const navigation = Promise.resolve(adapter.dispatchCommand({ kind: 'navigate', commandId: 'navigate', browserSessionId: 'browser_session_1', viewId: 'view_1', url: 'https://example.test/next' }, { deadlineMs: Date.now() + 20 }))
                .then((result) => { navigationResult = result; });
            await vi.advanceTimersByTimeAsync(20);
            expect(navigationResult).toMatchObject({ status: 'failed' });
            await navigation;
            const healthy = transport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
            await expect(healthy).resolves.toEqual({ product: 'healthy' });
        } finally {
            adapter.dispose();
            transport.dispose();
            vi.useRealTimers();
        }
    });
    it('distinguishes pre-dispatch abort from aborting a sent command while preserving AbortError', async () => {
        const fake = createFakeJsonClient();
        const transport = createBrowserSidecarCdpTransport({ client: fake.client });
        try {
            const preflight = new AbortController();
            preflight.abort();
            await expect(transport.dispatchBrowserCommand({ method: 'Input.insertText', signal: preflight.signal }))
                .rejects.toMatchObject({ name: 'AbortError', dispatchStatus: 'not_dispatched' });
            expect(fake.sent).toEqual([]);
            const issued = new AbortController();
            const command = transport.dispatchBrowserCommand({ method: 'Input.insertText', signal: issued.signal });
            const canceled = expect(command).rejects.toMatchObject({ name: 'AbortError', dispatchStatus: 'unknown' });
            await waitForSent(fake.sent, 1);
            issued.abort();
            await canceled;
            expect(fake.sent).toHaveLength(1);
        } finally { transport.dispose(); }
    });

    it('distinguishes proven pre-send refusal from an outstanding command losing its acknowledgement', async () => {
        const fake = createFakeJsonClient();
        const transport = createBrowserSidecarCdpTransport({ client: fake.client });
        try {
            await expect(transport.dispatchBrowserCommand({ method: 'Input.insertText', deadlineMs: Date.now() - 1 }))
                .rejects.toMatchObject({ code: 'cdp_request_timeout', dispatchStatus: 'not_dispatched' });
            expect(fake.sent).toEqual([]);
            const pending = transport.dispatchBrowserCommand({ method: 'Input.insertText', params: { text: 'ordinary text' } });
            const failed = expect(pending).rejects.toMatchObject({ code: 'cdp_transport_closed', dispatchStatus: 'unknown' });
            await waitForSent(fake.sent, 1);
            fake.close();
            await failed;
            await expect(transport.dispatchBrowserCommand({ method: 'Input.insertText' }))
                .rejects.toMatchObject({ code: 'cdp_transport_closed', dispatchStatus: 'not_dispatched' });
            expect(fake.sent).toHaveLength(1);
        } finally { transport.dispose(); }
    });

    it.each([
        { method: 'Target.detachedFromTarget', params: { sessionId: 'old-session' } },
        { method: 'Target.targetDestroyed', params: { targetId: 'old-page' } },
    ])('settles outstanding page commands on $method without waiting for a reply', async event => {
        const fake = createFakeJsonClient();
        const transport = createBrowserSidecarCdpTransport({ client: fake.client });
        try {
            const oldPage = transport.dispatchPageCommand({ targetId: 'old-page', sessionId: 'old-session', method: 'Page.stopScreencast' });
            const outcome = oldPage.then(() => 'replied', (error: unknown) => error);
            const newPage = transport.dispatchPageCommand({ targetId: 'new-page', sessionId: 'new-session', method: 'Page.startScreencast' });
            const browser = transport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
            void newPage.catch(() => undefined);
            void browser.catch(() => undefined);
            fake.emit(event);
            fake.emit(responseFor(fake.sent[1], { started: true }));
            fake.emit(responseFor(fake.sent[2], { product: 'healthy' }));
            await expect(newPage).resolves.toEqual({ started: true });
            await expect(browser).resolves.toEqual({ product: 'healthy' });
            // A healthy command completing after the lifecycle event is enough time for
            // settlement. Fall through deterministically if the old command is still pending.
            await expect(Promise.race([outcome, Promise.resolve('still waiting')]))
                .resolves.toMatchObject({ code: 'cdp_page_detached', dispatchStatus: 'unknown' });
            fake.emit(responseFor(fake.sent[0], {}));
            const afterLateReply = transport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
            fake.emit(responseFor(fake.sent[3], { product: 'still healthy' }));
            await expect(afterLateReply).resolves.toEqual({ product: 'still healthy' });
        } finally { transport.dispose(); }
    });

    it('keeps large screenshot responses and screencast events healthy alongside unrelated responses on a real pipe', async () => {
        const data = 'A'.repeat(1024 * 1024 + 4);
        let screenshotId: unknown;
        const server = await startCdpPipeServer((message) => {
            if (message.method === 'Page.captureScreenshot') {
                screenshotId = message.id;
                return undefined;
            }
            return [
                { method: 'Page.screencastFrame', sessionId: 'page', params: { data } },
                { id: screenshotId, result: { data } },
                { id: message.id, result: { product: 'Chrome/Test' } },
            ];
        });
        const transport = await connectBrowserSidecarCdpTransport({ pipe: server.pipe });
        try {
            const events: unknown[] = [];
            transport.subscribeCdpEvents((event) => events.push(event));
            const screenshot = transport.dispatchBrowserCommand({ method: 'Page.captureScreenshot' });
            const version = transport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
            const results = await Promise.allSettled([screenshot, version]);
            expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
            if (results[0].status === 'fulfilled') expect(results[0].value).toEqual({ data });
            if (results[1].status === 'fulfilled') expect(results[1].value).toEqual({ product: 'Chrome/Test' });
            expect(events).toEqual([{ method: 'Page.screencastFrame', sessionId: 'page', params: { data } }]);
        } finally {
            transport.dispose();
            await server.close();
        }
    });

    it('uses the containing deadline beyond five seconds and isolates cancellation and late replies', async () => {
        vi.useFakeTimers();
        const fake = createFakeJsonClient();
        const transport = createBrowserSidecarCdpTransport({ client: fake.client });
        try {
            const abort = new AbortController();
            const long = transport.dispatchBrowserCommand({ method: 'Long', deadlineMs: Date.now() + 10_000 });
            const cancelled = transport.dispatchBrowserCommand({ method: 'Cancelled', signal: abort.signal });
            const cancelledResult = Promise.allSettled([cancelled]);
            const longResult = Promise.allSettled([long]);
            await vi.advanceTimersByTimeAsync(6_000);
            abort.abort();
            expect(await cancelledResult).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
            fake.emit(responseFor(fake.sent[1], {}));
            fake.emit(responseFor(fake.sent[0], { finished: true }));
            expect(await longResult).toEqual([{ status: 'fulfilled', value: { finished: true } }]);
            const timed = transport.dispatchBrowserCommand({ method: 'Timed', deadlineMs: Date.now() + 10 });
            const timedResult = Promise.allSettled([timed]);
            await vi.advanceTimersByTimeAsync(10);
            expect(await timedResult).toMatchObject([{ status: 'rejected', reason: { code: 'cdp_request_timeout' } }]);
            fake.emit(responseFor(fake.sent[2], {}));
            const next = transport.dispatchBrowserCommand({ method: 'Next' });
            fake.emit(responseFor(fake.sent[3], { healthy: true }));
            await expect(next).resolves.toEqual({ healthy: true });
        } finally {
            transport.dispose();
            vi.useRealTimers();
        }
    });

    it('opens a focused page through Target.createTarget, attachToTarget, and activateTarget', async () => {
        const mod = await loadTransportModule();

        expect(mod?.createBrowserSidecarCdpTransport).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpTransport) return;

        const fake = createFakeJsonClient();
        const transport = mod.createBrowserSidecarCdpTransport({
            client: fake.client,
        });

        const opened = transport.openPage({
            url: 'https://browser.example.test/open',
            focus: true,
        });

        await waitForSent(fake.sent, 1);
        expect(fake.sent[0]).toMatchObject({
            method: 'Target.createTarget',
            params: { url: 'https://browser.example.test/open' },
        });
        fake.emit(responseFor(fake.sent[0], { targetId: 'target_secret' }));

        await waitForSent(fake.sent, 2);
        expect(fake.sent[1]).toMatchObject({
            method: 'Target.attachToTarget',
            params: { targetId: 'target_secret', flatten: true },
        });
        fake.emit(responseFor(fake.sent[1], { sessionId: 'session_secret' }));

        await waitForSent(fake.sent, 3);
        expect(fake.sent[2]).toMatchObject({
            method: 'Target.activateTarget',
            params: { targetId: 'target_secret' },
        });
        fake.emit(responseFor(fake.sent[2], {}));

        await expect(opened).resolves.toEqual({
            targetId: 'target_secret',
            sessionId: 'session_secret',
        });
    });

    it('correlates response ids, ignores CDP events, and dispatches page commands on the flattened session', async () => {
        const mod = await loadTransportModule();

        expect(mod?.createBrowserSidecarCdpTransport).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpTransport) return;

        const fake = createFakeJsonClient();
        const transport = mod.createBrowserSidecarCdpTransport({
            client: fake.client,
        });

        const result = transport.dispatchPageCommand({
            targetId: 'target_secret',
            sessionId: 'session_secret',
            method: 'Page.navigate',
            params: { url: 'https://browser.example.test/next' },
        });

        await waitForSent(fake.sent, 1);
        expect(fake.sent[0]).toMatchObject({
            sessionId: 'session_secret',
            method: 'Page.navigate',
            params: { url: 'https://browser.example.test/next' },
        });

        fake.emit({
            method: 'Target.targetInfoChanged',
            params: { targetId: 'unrelated_target' },
        });
        fake.emit(responseFor(fake.sent[0], { frameId: 'frame_1' }));

        await expect(result).resolves.toEqual({ frameId: 'frame_1' });
    });

    it('delivers CDP event notifications to subscribers and stops after unsubscribe', async () => {
        const mod = await loadTransportModule();

        expect(mod?.createBrowserSidecarCdpTransport).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpTransport) return;

        const fake = createFakeJsonClient();
        const transport = mod.createBrowserSidecarCdpTransport({
            client: fake.client,
        });

        const received: Array<Record<string, unknown>> = [];
        const unsubscribe = transport.subscribeCdpEvents((notification) => {
            received.push(notification);
        });

        // A response (with id) is correlated, not delivered as an event.
        const command = transport.dispatchPageCommand({
            targetId: 'target_secret',
            sessionId: 'session_secret',
            method: 'Page.navigate',
            params: { url: 'https://browser.example.test/next' },
        });
        await waitForSent(fake.sent, 1);
        fake.emit(responseFor(fake.sent[0], { frameId: 'frame_1' }));
        await expect(command).resolves.toEqual({ frameId: 'frame_1' });

        fake.emit({
            method: 'Network.requestWillBeSent',
            sessionId: 'session_secret',
            params: { requestId: 'r1', request: { url: 'https://browser.example.test/a' } },
        });
        expect(received).toEqual([{
            method: 'Network.requestWillBeSent',
            sessionId: 'session_secret',
            params: { requestId: 'r1', request: { url: 'https://browser.example.test/a' } },
        }]);

        unsubscribe();
        fake.emit({ method: 'Network.responseReceived', sessionId: 'session_secret', params: {} });
        expect(received).toHaveLength(1);
    });

    it('rejects protocol failures without leaking endpoint, target, or session details', async () => {
        const mod = await loadTransportModule();

        expect(mod?.createBrowserSidecarCdpTransport).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpTransport) return;

        const fake = createFakeJsonClient();
        const transport = mod.createBrowserSidecarCdpTransport({
            client: fake.client,
        });

        const command = transport.dispatchPageCommand({
            targetId: 'target_secret',
            sessionId: 'session_secret',
            method: 'Page.navigate',
            params: { url: 'https://browser.example.test/next' },
        });
        await waitForSent(fake.sent, 1);
        fake.emit({
            id: fake.sent[0].id,
            error: {
                code: -32000,
                message: 'raw failure ws://127.0.0.1:9222/devtools/browser/token session_secret target_secret',
            },
        });

        await expect(command).rejects.toMatchObject({
            code: 'cdp_command_failed',
        });
        await expect(command).rejects.not.toThrow(/ws:\/\/|session_secret|target_secret/u);
    });

    it('rejects unknown response ids, malformed responses, close, containing deadline, and dispose', async () => {
        const mod = await loadTransportModule();

        expect(mod?.createBrowserSidecarCdpTransport).toBeTypeOf('function');
        if (!mod?.createBrowserSidecarCdpTransport) return;

        const unknownIdClient = createFakeJsonClient();
        const unknownIdTransport = mod.createBrowserSidecarCdpTransport({
            client: unknownIdClient.client,
        });
        const unknownIdCommand = unknownIdTransport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
        await waitForSent(unknownIdClient.sent, 1);
        unknownIdClient.emit({ id: unknownIdClient.sent[0].id + 100, result: {} });
        await expect(unknownIdCommand).rejects.toMatchObject({ code: 'cdp_protocol_error' });

        const malformedClient = createFakeJsonClient();
        const malformedTransport = mod.createBrowserSidecarCdpTransport({
            client: malformedClient.client,
        });
        const malformedCommand = malformedTransport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
        await waitForSent(malformedClient.sent, 1);
        malformedClient.emit('not a json-rpc response');
        await expect(malformedCommand).rejects.toMatchObject({ code: 'cdp_malformed_response' });

        const closedClient = createFakeJsonClient();
        const closedTransport = mod.createBrowserSidecarCdpTransport({
            client: closedClient.client,
        });
        const closedCommand = closedTransport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
        await waitForSent(closedClient.sent, 1);
        closedClient.close(new Error('socket closed at ws://127.0.0.1:9222/devtools/browser/token'));
        await expect(closedCommand).rejects.toMatchObject({ code: 'cdp_transport_closed' });
        await expect(closedCommand).rejects.not.toThrow(/ws:\/\//u);

        const timeoutClient = createFakeJsonClient();
        const timeoutTransport = mod.createBrowserSidecarCdpTransport({
            client: timeoutClient.client,
        });
        await expect(timeoutTransport.dispatchBrowserCommand({ method: 'Browser.getVersion', deadlineMs: Date.now() + 5 }))
            .rejects.toMatchObject({ code: 'cdp_request_timeout' });

        const disposedClient = createFakeJsonClient();
        const disposedTransport = mod.createBrowserSidecarCdpTransport({
            client: disposedClient.client,
        });
        const disposedCommand = disposedTransport.dispatchBrowserCommand({ method: 'Browser.getVersion' });
        await waitForSent(disposedClient.sent, 1);
        disposedTransport.dispose();
        await expect(disposedCommand).rejects.toMatchObject({ code: 'cdp_transport_disposed' });
    });

    it('connects to the child-owned pipe and rejects malformed JSON privately', async () => {
        const mod = await loadTransportModule();

        expect(mod?.connectBrowserSidecarCdpTransport).toBeTypeOf('function');
        if (!mod?.connectBrowserSidecarCdpTransport) return;

        const server = await startCdpPipeServer((message) => {
            if (message.method === 'Browser.getVersion') {
                return { id: message.id, result: { product: 'Chrome/Test' } };
            }
            return 'not-json';
        });
        try {
            const transport = await mod.connectBrowserSidecarCdpTransport({
                pipe: server.pipe,
            });
            await expect(transport.dispatchBrowserCommand({ method: 'Browser.getVersion' }))
                .resolves.toEqual({ product: 'Chrome/Test' });

            const malformed = transport.dispatchBrowserCommand({ method: 'Malformed.response' });
            await expect(malformed).rejects.toMatchObject({ code: 'cdp_malformed_response' });
            await expect(malformed).rejects.not.toThrow(/ws:\/\/|server-token/u);
            transport.dispose();
        } finally {
            await server.close();
        }
    });
});

describe('Workflow browser availability', () => {
    it.each([
        { scenario: 'browser fails to provision', inSetup: false, outcome: 'not_set_up', runReason: 'workflow_not_set_up' },
        { scenario: 'browser disconnects', inSetup: false, outcome: 'not_set_up', runReason: 'workflow_not_set_up' },
        { scenario: 'computer restarts before recording the browser result', inSetup: false, outcome: 'not_set_up', runReason: 'outcome_uncertain' },
        { scenario: 'app is unreachable', inSetup: false, outcome: 'failed', runReason: 'workflow_tests_failed' },
        { scenario: 'app is unreachable', inSetup: true, outcome: 'failed', runReason: 'workflow_tests_failed' },
        { scenario: 'app answers with an HTTP error', inSetup: false, outcome: 'failed', runReason: 'workflow_tests_failed' },
    ])('settles when $scenario (inside setup: $inSetup)', async ({ scenario, inSetup, outcome, runReason }) => {
        const restart = scenario === 'computer restarts before recording the browser result';
        const chromium = createFakeJsonClient(command => {
            if (command.method === 'Target.createTarget') return { targetId: 'target' };
            if (command.method === 'Target.attachToTarget') return { sessionId: 'native-session' };
            if (command.method !== 'Page.navigate') return {};
            if (scenario === 'browser disconnects' || restart) {
                chromium.close(new Error('Private Chromium socket detail'));
                return undefined;
            }
            return { errorText: scenario === 'app is unreachable'
                ? 'net::ERR_CONNECTION_REFUSED' : 'net::ERR_HTTP_RESPONSE_CODE_FAILURE' };
        });
        const transport = createBrowserSidecarCdpTransport({ client: chromium.client });
        const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: 'browser', sidecarId: 'sidecar', transport });
        const broker = createBrowserDaemonControlBroker();
        broker.registerAdapter(adapter);
        const store = createInMemoryWorkflowCoordinatorStore();
        const open: WorkflowActionLeafV1 = { id: 'open', kind: 'action', actionId: 'browser.view.open', input: {
            kind: { kind: 'literal', value: 'openView' }, commandId: { kind: 'literal', value: 'open' },
            browserSessionId: { kind: 'literal', value: 'browser' }, viewId: { kind: 'literal', value: 'app' },
            platform: { kind: 'literal', value: 'web' },
            target: { kind: 'literal', value: { kind: 'externalUrl', targetId: 'app', url: 'https://app.example.test/' } },
        } };
        const definition: WorkflowDefinitionV1 = { version: 1, purpose: 'test', defaults: {}, inputs: [],
            blocks: inSetup ? [{ id: 'setup', kind: 'group', purpose: 'setup', body: [open] }] : [open] };
        const workspace = { machineId: 'machine', directory: '/workspace', checkoutRootPath: '/workspace' };
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
            definition,
            context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
                workspaceTarget: { project: workspace }, authorization: { principal: { kind: 'host' } } },
            admission: { kind: 'user' },
            effects: { resolveTargetAvailability: async () => true,
                readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec('browser.view.open'))) },
        });
        if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
        const runtimeActionExecute = createBrowserDaemonRuntimeActionExecutor({
            control: createBrowserDaemonControlRoutes({ broker }),
            ...(scenario === 'browser fails to provision' ? { provisionAutomationRuntime: async () => 'failed' as const } : {}),
            featureGate: { isEnabled: () => true, refresh: async () => {} },
        });
        const createCoordinator = (crashDuringWrite = false) => createWorkflowCoordinator({
            store: crashDuringWrite ? { ...store, commitFact: async fact => {
                if (fact.reason === 'browser_adapter_unavailable') throw new Error('simulated computer stop before step settlement');
                return await store.commitFact(fact);
            } } : store,
            resolveWorkspace: async () => ({ ok: true, workspace }),
            executeStep: async () => { throw new Error('No agent step in this test'); },
            action: {
                executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
                buildContext: async params => ({ ...buildWorkflowActionContext(params), bypassApprovals: true }),
                observeRun: async () => { throw new Error('No child Run in this test'); },
            },
        });
        try {
            const run = { ...accepted.snapshot, runId: 'browser-test', observesRunFromStart: true };
            if (restart) {
                await expect(createCoordinator(true).run(run)).rejects.toThrow('simulated computer stop before step settlement');
                expect(store.list().find(invocation => invocation.blockId === open.id)).toMatchObject({ lifecycle: 'admitting' });
                const commandsBeforeReclaim = chromium.sent.length;
                await expect(createCoordinator().run({ ...run, observesRunFromStart: false }))
                    .resolves.toMatchObject({ state: runReason });
                expect(store.list().find(invocation => invocation.blockId === open.id))
                    .toMatchObject({ lifecycle: 'outcome_uncertain', reason: runReason });
                expect(chromium.sent).toHaveLength(commandsBeforeReclaim);
                return;
            }
            const result = await createCoordinator().run(run);
            if (scenario === 'browser fails to provision') expect(chromium.sent).toHaveLength(0);
            else expect(chromium.sent).toContainEqual(expect.objectContaining({ method: 'Page.navigate' }));
            const row = store.list().find(invocation => invocation.blockId === open.id);
            expect(row).toMatchObject({ lifecycle: 'failed' });
            expect.soft(readWorkflowTestOutcomeV1([{ index: { lifecycle: row!.lifecycle },
                progress: { reason: { code: row!.reason!, message: row!.reasonMessage } } }])).toBe(outcome);
            expect.soft(result).toMatchObject({ state: 'failed', reason: runReason });
            if (outcome === 'not_set_up') expect(row?.reasonMessage).not.toContain('CDP');
        } finally {
            adapter.dispose();
            transport.dispose();
        }
    });
});
