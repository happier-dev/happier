import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as filesystem from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { installLocalServiceCensusFixture } from '../../local/services/inventory/platform/censusFixture.testkit';
import { createSidecarCdpDiagnosticsRuntime } from './diagnostics/runtime';
import { createBrowserDiagnosticsDaemonStore } from '../diagnostics/store';
import { createBrowserDiagnosticsRoutes } from '../diagnostics/routes';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserAutomationOwnerRegistry } from '../automation/owners';
import { createBrowserAutomationDaemonService } from '../automation/service';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import type { BrowserSidecarCdpEventSubscriber } from './controlAdapter';
import { BrowserSidecarCdpTransportError } from './cdpTransport';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import type { SidecarBrowserBinaryCandidate } from './binary';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import * as productSource from './productSource';
import * as chromiumInstaller from '@/packagedRuntime/installables/sourceAdapters/chromiumForTesting';

// The native process census reads the OS filesystem; lifecycle and ownership projection stay real.
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, readFile: vi.fn(actual.readFile), readdir: vi.fn(actual.readdir), readlink: vi.fn(actual.readlink) };
});
const actualFilesystem = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
let profileRoot: string;
beforeEach(async () => {
    profileRoot = await actualFilesystem.mkdtemp(join(tmpdir(), 'browser-product-source-'));
    installLocalServiceCensusFixture([{ pid: 42, ppid: process.pid, command: ['chromium'] }]);
    // The process census substitutes only procfs; retained profile storage uses the real filesystem.
    for (const method of ['readFile', 'readdir', 'readlink'] as const) {
        const procfs = vi.mocked(filesystem[method]).getMockImplementation()!;
        // Node filesystem overloads share the same external boundary here.
        vi.mocked(filesystem[method]).mockImplementation(((path: unknown, ...args: unknown[]) =>
            Reflect.apply(String(path).startsWith('/proc/') || path === '/proc' ? procfs : actualFilesystem[method],
                undefined, [path, ...args])) as never);
    }
});
afterEach(async () => { await actualFilesystem.rm(profileRoot, { recursive: true, force: true }); });

const MANAGED_PROVENANCE = {
    origin: 'managed_package' as const,
    pinnedVersion: '127.0.6533.88',
    channel: 'stable' as const,
    integrityDigest: `sha256:${'a'.repeat(64)}`,
    license: 'BSD-3-Clause',
};

function managedCandidate(): SidecarBrowserBinaryCandidate {
    return {
        source: 'managedBrowserPackage',
        executablePath: '/home/u/.happier/tools/browser-chromium/current/chrome',
        discoveryKind: 'managedRuntime',
        available: true,
        provenance: MANAGED_PROVENANCE,
    };
}

describe('browser sidecar product source owner', () => {
    it('routes interaction and current-generation diagnostics to the owning Session through the product source', async () => {
        class OwnedProcess extends EventEmitter {
            pid = 42;
            stderr = new PassThrough();
            stdio = [null, null, this.stderr, new PassThrough(), new PassThrough()];
            kill() { queueMicrotask(() => this.emit('exit', 0, 'SIGTERM')); return true; }
        }
        const profileStore = createBrowserProfileStore({
            storageRootDirectory: profileRoot,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: profileRoot }),
            removeDirectory: async () => undefined,
        });
        const connections = new Map<string, { emit: BrowserSidecarCdpEventSubscriber; pasted: string[] }>();
        const factory = productSource.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux', profileStore,
            resolveManagedCandidate: async () => managedCandidate(),
            createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({
                ...input,
                // Only OS processes and the CDP network are substituted; Session routing,
                // launch/control/interaction owners and Action settlement remain real.
                spawnProcess: () => {
                    const child = new OwnedProcess();
                    return child;
                },
                connectTransport: async () => {
                    const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
                    const pasted: string[] = [];
                    connections.set(input.browserSessionId, {
                        pasted, emit: event => { for (const listener of [...listeners]) listener(event); },
                    });
                    return { transport: {
                        openPage: async () => ({ targetId: 'target', sessionId: 'cdp' }),
                        dispatchPageCommand: async command => {
                            if (command.method === 'Page.getFrameTree') {
                                return { frameTree: { frame: { id: 'main', loaderId: 'initial-document', url: 'https://example.test' } } };
                            }
                            if (command.method === 'Runtime.evaluate' && command.params?.expression === 'document.readyState') {
                                return { result: { value: 'complete' } };
                            }
                            if (command.method === 'Runtime.evaluate') return { result: { value: `selected:${input.browserSessionId}` } };
                            if (command.method === 'Input.insertText') pasted.push(String(command.params?.text));
                            return {};
                        },
                        dispatchBrowserCommand: async (command: Readonly<{ method: string }>) => {
                            // This engine only ends by signal.
                            if (command.method === 'Browser.close') throw new Error('fixture_refused');
                            return { success: true };
                        },
                        subscribeCdpEvents: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
                    } };
                },
            }),
        });
        const runtime = await factory({ machineId: 'machine' });
        if (!runtime.ok) throw new Error(runtime.errorCode);
        const capture = runtime.contextCapture;
        if (!capture?.subscribeCdpEvents || !capture.subscribeViewLifecycle || !capture.getNavigationState) throw new Error('live capture missing');
        const diagnosticsStore = createBrowserDiagnosticsDaemonStore({ machineId: 'machine' });
        const diagnostics = createSidecarCdpDiagnosticsRuntime({ ownerAccountId: 'machine', store: diagnosticsStore,
            contextCapture: { ...capture, getNavigationState: capture.getNavigationState, subscribeCdpEvents: capture.subscribeCdpEvents,
                subscribeViewLifecycle: capture.subscribeViewLifecycle }, isEnabled: () => true });
        const diagnosticsRoutes = createBrowserDiagnosticsRoutes({ store: diagnosticsStore });
        const service = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({
            transport: createControlAdapterAutomationTransport({ adapter: runtime.adapter, contextCapture: capture }),
        }) });
        let requestId = 0;
        const execute = (browserSessionId: string, actionKind: 'clipboardRead' | 'clipboardWrite' | 'getInteractionState', payload = {}) => service.execute({
            v: 1, browserSessionId, viewId: 'view', automationRequestId: `clipboard:${++requestId}`,
            navigationGeneration: capture?.getNavigationState?.({ browserSessionId, viewId: 'view' })?.navigationGeneration ?? 0,
            requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture' }, actionKind, payload, timeoutMs: 10_000,
        });
        const changed: string[] = [];
        const unsubscribe = capture?.interactions?.subscribe(view => changed.push(view.browserSessionId));
        try {
            for (const browserSessionId of ['session-a', 'session-b']) {
                expect(await runtime.adapter.dispatchCommand({ kind: 'openView', commandId: `open:${browserSessionId}`,
                    browserSessionId, viewId: 'view', platform: 'web', focus: true,
                    target: { kind: 'externalUrl', targetId: 'fixture', url: 'https://example.test' },
                })).toMatchObject({ status: 'dispatched' });
                expect(await execute(browserSessionId, 'clipboardRead')).toMatchObject({ status: 'succeeded',
                    interactionResult: { kind: 'clipboard', text: `selected:${browserSessionId}` }, resultSummary: {} });
                expect(await execute(browserSessionId, 'clipboardWrite', { text: `paste:${browserSessionId}` }))
                    .toMatchObject({ status: 'succeeded' });
                expect(connections.get(browserSessionId)?.pasted).toEqual([`paste:${browserSessionId}`]);
            }
            const view = { browserSessionId: 'session-a', viewId: 'view' };
            const lifetime = new AbortController();
            const captureView = { ...view, viewId: 'capture' };
            expect(await runtime.adapter.dispatchCommand({
                ...captureView, kind: 'openView', commandId: 'capture', platform: 'web', focus: false, retireOnAbort: true,
                target: { kind: 'externalUrl', targetId: 'capture', url: 'https://example.test/capture' },
            }, { signal: lifetime.signal })).toMatchObject({ status: 'dispatched' });
            try {
                expect((await profileStore.readRetainedSessionPages()).find(page => page.browserSessionId === view.browserSessionId))
                    .toMatchObject({ viewId: view.viewId });
            } finally { lifetime.abort(); }
            const emit = (method: string, params: Record<string, unknown>) => connections.get('session-a')?.emit({ method, params, sessionId: 'cdp' });
            emit('Page.frameNavigated', { frame: { id: 'main', loaderId: 'document-1', url: 'https://example.test/next' } });
            const navigationGeneration = capture.getNavigationState?.(view)?.navigationGeneration;
            expect(navigationGeneration).toBe(1);
            emit('Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'current page' }] });
            const read = { ...view, navigationGeneration: navigationGeneration! };
            const initial = await diagnosticsRoutes.readViewSnapshot(read);
            expect(initial.revision).toBeGreaterThan(0);
            expect(initial.snapshot.events).toEqual(expect.arrayContaining([expect.objectContaining({
                family: 'console', fidelity: 'cdp', navigationGeneration: 1,
            })]));
            const delta = diagnosticsRoutes.readViewSnapshot({ ...read, sinceRevision: initial.revision });
            emit('Network.requestWillBeSent', { requestId: 'next', request: { method: 'GET', url: 'https://example.test/api' } });
            emit('Network.loadingFinished', { requestId: 'next', timestamp: 2, encodedDataLength: 7 });
            const diagnosticsDelta = await delta;
            expect(diagnosticsDelta.snapshot.events).toEqual([expect.objectContaining({ family: 'network', navigationGeneration: 1 })]);
            const reconnected = await diagnosticsRoutes.readViewSnapshot(read);
            expect(reconnected.snapshot.events).toEqual(expect.arrayContaining([
                expect.objectContaining({ family: 'console', navigationGeneration: 1 }),
                expect.objectContaining({ family: 'network', navigationGeneration: 1 }),
            ]));
            expect((await diagnosticsRoutes.readViewSnapshot({ browserSessionId: 'session-b', viewId: 'view', navigationGeneration: 0 })).snapshot.events)
                .not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'network.finished' })]));
            connections.get('session-a')?.emit({ method: 'Page.javascriptDialogOpening', sessionId: 'cdp',
                params: { type: 'prompt', message: 'private dialog', defaultPrompt: 'private default' } });
            expect(changed).toContain('session-a');
            expect(await execute('session-a', 'getInteractionState')).toMatchObject({ status: 'succeeded',
                resultSummary: { dialog: { type: 'prompt', message: 'private dialog' } } });
            expect(await execute('session-b', 'getInteractionState')).toMatchObject({ status: 'succeeded',
                resultSummary: { dialog: null } });
            expect(capture?.interactions?.getState({ browserSessionId: 'session-a', viewId: 'view' })?.dialog?.message).toBe('private dialog');
            const timeline = JSON.stringify(service.getTimeline({ browserSessionId: 'session-a', viewId: 'view' }));
            for (const privateValue of ['selected:session-a', 'paste:session-a', 'private dialog', 'private default']) {
                expect(timeline).not.toContain(privateValue);
            }
            expect(await runtime.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close-a', browserSessionId: 'session-a', viewId: 'view' }))
                .toMatchObject({ status: 'dispatched' });
            expect(capture?.interactions?.getState({ browserSessionId: 'session-a', viewId: 'view' })).toBeNull();
            const changesAfterClose = [...changed];
            connections.get('session-a')?.emit({ method: 'Page.javascriptDialogOpening', sessionId: 'cdp',
                params: { type: 'alert', message: 'retired dialog' } });
            expect(changed).toEqual(changesAfterClose);
            expect(await execute('session-b', 'clipboardRead')).toMatchObject({ status: 'succeeded',
                interactionResult: { kind: 'clipboard', text: 'selected:session-b' } });
            // Somebody followed a link, then the engine stopped: the page it showed last is offered again.
            connections.get('session-b')?.emit({ method: 'Page.frameNavigated', sessionId: 'cdp',
                params: { frame: { id: 'main', loaderId: 'document-2', url: 'https://example.test/followed' } } });
            await runtime.readResourceTargets?.().find(target => target.ownerRef === 'session-b')?.root.stop?.();
            const followed = { kind: 'openView', viewId: 'view', target: { kind: 'externalUrl', url: 'https://example.test/followed' } };
            const left = runtime.adapter.listTerminalViews?.('session-b') ?? [];
            expect(left).toMatchObject([{ closedAfterRestart: followed }]);
            expect((await profileStore.readRetainedSessionPages()).filter(page => page.browserSessionId === 'session-b')).toMatchObject([followed]);
            expect(await runtime.adapter.dispatchCommand({ ...left[0]!.closedAfterRestart!, commandId: 'reopen-b' })).toMatchObject({ status: 'dispatched' });
            expect(runtime.adapter.listTerminalViews?.('session-b')).toEqual([]);
            // A page the person closed is not.
            await runtime.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close-b', browserSessionId: 'session-b', viewId: 'view' });
            expect(runtime.adapter.listTerminalViews?.('session-b')?.some(view => view.closedAfterRestart)).toBe(false);
        } finally {
            unsubscribe?.();
            service.dispose();
            diagnostics.dispose();
            await runtime.dispose?.();
        }
    });

    it('reopens the page at its last address after the engine exits', async () => {
        const view = { browserSessionId: 'session', viewId: 'view' };
        const owners = createBrowserAutomationOwnerRegistry();
        const engines: Array<Readonly<{
            die: () => void; disconnect: () => void; emit: BrowserSidecarCdpEventSubscriber;
        }>> = [];
        const profileStore = createBrowserProfileStore({
            storageRootDirectory: profileRoot,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: profileRoot }),
            removeDirectory: async () => undefined,
        });
        const runtime = await productSource.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux', profileStore,
            resolveManagedCandidate: async () => managedCandidate(),
            createLaunchOwnerFactory: input => {
                const stderr = new PassThrough();
                // Only the OS process and the CDP network are substituted.
                const child = Object.assign(new EventEmitter(), { pid: 42, stderr,
                    stdio: [null, null, stderr, new PassThrough(), new PassThrough()], kill: () => true });
                return createBrowserSidecarLaunchOwnerControlAdapterFactory({
                    ...input,
                    spawnProcess: () => child,
                    connectTransport: async () => {
                        const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
                        const closed = Promise.withResolvers<BrowserSidecarCdpTransportError>();
                        engines.push({ emit: event => { for (const listener of [...listeners]) listener(event); },
                            die: () => { child.emit('exit', null, 'SIGKILL'); },
                            disconnect: () => closed.resolve(new BrowserSidecarCdpTransportError('cdp_transport_closed', 'closed')),
                        });
                        return { transport: {
                            closed: closed.promise,
                            openPage: async () => ({ targetId: 'target', sessionId: 'cdp' }),
                            dispatchPageCommand: async () => ({}),
                            dispatchBrowserCommand: async () => ({ success: true }),
                            subscribeCdpEvents: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
                        } };
                    },
                });
            },
        })({ machineId: 'machine', resolveInputControl: owners.getInputControl });
        if (!runtime.ok) throw new Error(runtime.errorCode);
        const broker = createBrowserDaemonControlBroker();
        broker.registerAdapter(runtime.adapter);
        const automation = createBrowserAutomationDaemonService({ owners,
            adapter: createBrowserAutomationCdpAdapter({ transport: createControlAdapterAutomationTransport({
                adapter: runtime.adapter, contextCapture: runtime.contextCapture,
            }) }),
            subscribeViewLifecycle: runtime.adapter.subscribeViewLifecycle,
        });
        const control = createBrowserDaemonControlRoutes({ broker, automation: () => automation });
        try {
            expect(await control.dispatchCommand({ ...view, kind: 'openView', commandId: 'open',
                platform: 'web', focus: true, target: { kind: 'externalUrl', targetId: 'fixture', url: 'https://example.test' },
            })).toMatchObject({ status: 'dispatched' });
            engines[0]!.emit({ method: 'Page.frameNavigated', sessionId: 'cdp',
                params: { frame: { id: 'main', loaderId: 'document-2', url: 'https://example.test/followed' } } });
            await automation.getInputControl(view).beginConfidentialityHold();
            const watched = broker.watchViews({ browserSessionId: 'session', knownViewIds: ['view'] });
            engines[0]!.disconnect();
            await watched;
            const left = broker.listViews('session');
            expect(left).toMatchObject([{ viewId: 'view', events: [{ kind: 'viewClosed' }], closedAfterRestart: {
                kind: 'openView', viewId: 'view', target: { kind: 'externalUrl', url: 'https://example.test/followed' } } }]);
            const reopen = left[0]!.closedAfterRestart!;
            expect(await control.dispatchCommand({ ...reopen, commandId: 'before-exit' })).toMatchObject({
                status: 'failed', error: { code: 'permission_denied' },
            });
            engines[0]!.die();
            await expect.poll(() => automation.getInputControl(view).isObservationHeld()).toBe(false);
            expect(await control.dispatchCommand({ ...reopen, commandId: 'reopen' })).toMatchObject({ status: 'dispatched' });
            expect(engines).toHaveLength(2);
            expect(broker.listViews('session')).toMatchObject([{ viewId: 'view', events: expect.arrayContaining([
                expect.objectContaining({ kind: 'viewOpened' })]) }]);
        } finally {
            for (const engine of engines) { engine.disconnect(); engine.die(); }
            automation.dispose();
            await runtime.dispose?.();
        }
    });

    it.each(['daemon stop', 'target destroyed before daemon stop', 'engine exit before daemon stop', 'closeView', 'closeView during save', 'logout'] as const)(
        'offers the page last visited after restart when appropriate: %s', async mode => {
            const view = { browserSessionId: 'session', viewId: 'view' };
            const firstUrl = 'http://127.0.0.1:39145/';
            const lastUrl = `${firstUrl}sign-in/`;
            const createStore = () => createBrowserProfileStore({
                storageRootDirectory: profileRoot,
                partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: profileRoot }),
            });
            const profiles = createStore();
            const closeTarget = Promise.withResolvers<void>();
            const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
            const emit: BrowserSidecarCdpEventSubscriber = event => {
                for (const listener of [...listeners]) listener(event);
            };
            const disconnected = Promise.withResolvers<BrowserSidecarCdpTransportError>();
            const stderr = new PassThrough();
            const child = Object.assign(new EventEmitter(), { pid: 42, stderr,
                stdio: [null, null, stderr, new PassThrough(), new PassThrough()],
                kill() { child.emit('exit', null, 'SIGTERM'); return true; } });
            const destroyTarget = () => {
                emit({ method: 'Target.targetDestroyed', params: { targetId: 'target' } });
            };
            const endEngine = () => {
                destroyTarget();
                disconnected.resolve(new BrowserSidecarCdpTransportError('cdp_transport_closed', 'closed'));
                child.emit('exit', null, 'SIGTERM');
            };
            const createRuntime = (profileStore: ReturnType<typeof createStore>) =>
                productSource.createProductBrowserSidecarControlAdapterFactory({
                    platform: 'linux', profileStore,
                    resolveManagedCandidate: async () => managedCandidate(),
                    createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({
                        ...input,
                        spawnProcess: () => child,
                        connectTransport: async () => ({ transport: {
                            closed: disconnected.promise,
                            openPage: async () => ({ targetId: 'target', sessionId: 'cdp' }),
                            dispatchPageCommand: async command => command.method === 'Page.getFrameTree'
                                ? { frameTree: { frame: { id: 'main', loaderId: 'initial-document', url: firstUrl } } }
                                : {},
                            dispatchBrowserCommand: async command => {
                                if (command.method === 'Browser.close') endEngine();
                                if (command.method === 'Target.closeTarget') {
                                    destroyTarget();
                                    closeTarget.resolve();
                                }
                                return { success: true };
                            },
                            subscribeCdpEvents: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
                        } }),
                    }),
                })({ machineId: 'machine' });
            const runtime = await createRuntime(profiles);
            if (!runtime.ok || !runtime.contextCapture) throw new Error('Browser fixture unavailable');
            const stagedSave = Promise.withResolvers<void>();
            const releaseSave = Promise.withResolvers<void>();
            const completedSave = Promise.withResolvers<void>();
            let pendingForget: Promise<void> | undefined;
            let restoreFilesystem: (() => void) | undefined;
            try {
                const navigation = Promise.withResolvers<void>();
                runtime.contextCapture.subscribeBrowserEvents?.(event => {
                    if (event.kind === 'navigationStateChanged' && event.viewId === view.viewId && event.currentUrl === lastUrl) {
                        navigation.resolve();
                    }
                });
                expect(await runtime.adapter.dispatchCommand({
                    ...view, kind: 'openView', commandId: 'open', platform: 'web', focus: true,
                    target: { kind: 'externalUrl', targetId: 'site', url: firstUrl },
                })).toMatchObject({ status: 'dispatched' });
                if (mode === 'closeView during save') {
                    // Delay the real file replacement at the OS boundary while Close reaches CDP.
                    const rename = vi.spyOn(filesystem, 'rename').mockImplementation(async (source, destination) => {
                        if (basename(String(destination)) !== 'session-page.json') return actualFilesystem.rename(source, destination);
                        try {
                            stagedSave.resolve();
                            await releaseSave.promise;
                            await actualFilesystem.rename(source, destination);
                        } finally {
                            completedSave.resolve();
                        }
                    });
                    const rm = vi.spyOn(filesystem, 'rm').mockImplementation((path, options) => {
                        const removal = actualFilesystem.rm(path, options);
                        if (basename(String(path)) === 'session-page.json') pendingForget = removal;
                        return removal;
                    });
                    restoreFilesystem = () => { rename.mockRestore(); rm.mockRestore(); };
                }
                // A same-tab link requests the new document without a Browser command.
                emit({ method: 'Network.requestWillBeSent', sessionId: 'cdp', params: {
                    frameId: 'main', loaderId: 'signed-in', requestId: 'signed-in', type: 'Document',
                    request: { url: lastUrl, method: 'GET' },
                } });
                emit({ method: 'Network.responseReceived', sessionId: 'cdp', params: {
                    frameId: 'main', loaderId: 'signed-in', requestId: 'signed-in', type: 'Document',
                    response: { url: lastUrl, status: 200 },
                } });
                emit({ method: 'Page.frameNavigated', sessionId: 'cdp',
                    params: { frame: { id: 'main', loaderId: 'signed-in', url: lastUrl } } });
                await navigation.promise;
                if (mode === 'daemon stop' || mode === 'target destroyed before daemon stop' || mode === 'engine exit before daemon stop') {
                    // A forced daemon exit can skip disposal, so the latest address must already be on disk.
                    await expect.poll(() => profiles.readRetainedSessionPages())
                        .toMatchObject([{ ...view, target: { url: lastUrl } }]);
                }

                if (mode === 'target destroyed before daemon stop') {
                    // The flattened target can disappear before CDP and the child report exit.
                    destroyTarget();
                    expect(runtime.adapter.listViews?.(view.browserSessionId)).toEqual([]);
                } else if (mode === 'engine exit before daemon stop') {
                    endEngine();
                } else if (mode === 'closeView' || mode === 'closeView during save') {
                    if (mode === 'closeView during save') await stagedSave.promise;
                    const close = runtime.adapter.dispatchCommand({ ...view, kind: 'closeView', commandId: 'close' });
                    if (mode === 'closeView during save') {
                        await closeTarget.promise;
                        // Let the acknowledgement reach the retain/forget owner before the rename completes.
                        await new Promise<void>(resolve => setImmediate(resolve));
                        await pendingForget;
                        releaseSave.resolve();
                        await completedSave.promise;
                    }
                    expect(await close).toMatchObject({ status: 'dispatched' });
                    expect(await profiles.readRetainedSessionPages()).toEqual([]);
                } else if (mode === 'logout') {
                    expect(await profiles.purgeForLogout()).toMatchObject({ failedProfileIds: [] });
                }
                await runtime.dispose?.();

                const restarted = await createRuntime(createStore());
                if (!restarted.ok) throw new Error(restarted.errorCode);
                try {
                    const offered = restarted.adapter.listTerminalViews?.(view.browserSessionId);
                    if (mode === 'closeView' || mode === 'closeView during save' || mode === 'logout') {
                        expect(offered).toEqual([]);
                        expect(await createStore().readRetainedSessionPages()).toEqual([]);
                    } else {
                        expect(offered).toMatchObject([{ ...view, closedAfterRestart: { target: { url: lastUrl } } }]);
                    }
                } finally {
                    await restarted.dispose?.();
                }
            } finally {
                releaseSave.resolve();
                restoreFilesystem?.();
                await runtime.dispose?.();
            }
        },
    );

    it('qualifies native observation only for the exact owned headless Session view', async () => {
        class OwnedProcess extends EventEmitter {
            pid = 42;
            stderr = new PassThrough();
            stdio = [null, null, this.stderr, new PassThrough(), new PassThrough()];
            kill() { queueMicrotask(() => this.emit('exit', 0, 'SIGTERM')); return true; }
        }
        const profileStore = createBrowserProfileStore({
            storageRootDirectory: profileRoot,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: profileRoot }),
            removeDirectory: async () => undefined,
        });
        const factory = productSource.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux', profileStore,
            resolveManagedCandidate: async () => managedCandidate(),
            createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({
                ...input,
                // Only the OS process and CDP network transport are replaced; both actual
                // launch owners, Session profile ownership and view-binding logic remain real.
                spawnProcess: (_executable, args) => {
                    expect(args).toContain('--headless=new');
                    const process = new OwnedProcess();
                    return process;
                },
                connectTransport: async () => ({ transport: {
                    openPage: async () => ({ targetId: 'target', sessionId: 'cdp' }),
                    dispatchPageCommand: async () => ({}),
                    dispatchBrowserCommand: async (command: Readonly<{ method: string }>) => {
                        // This engine only ends by signal.
                        if (command.method === 'Browser.close') throw new Error('fixture_refused');
                        return { success: true };
                    },
                } }),
            }),
        });
        const automation = createBrowserAutomationOwnerRegistry();
        const runtime = await factory({ machineId: 'machine', resolveInputControl: automation.getInputControl,
            readSessionIdle: automation.readSessionIdle });
        expect(runtime.ok).toBe(true);
        if (!runtime.ok) return;
        const view = { browserSessionId: 'session', viewId: 'view' };
        try {
            expect(runtime.contextCapture?.resolveNativeObservation?.(view)).toBeUndefined();
            expect(await runtime.adapter.dispatchCommand({
                kind: 'openView', commandId: 'open', ...view, platform: 'web', focus: true,
                target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.test' },
            })).toMatchObject({ status: 'dispatched' });
            expect(runtime.contextCapture?.resolvePageHandle(view)).not.toBeNull();
            expect(runtime.contextCapture?.resolveNativeObservation?.(view)).toBe('not_observable');
            expect(runtime.contextCapture?.resolveNativeObservation?.({ ...view, viewId: 'unowned' })).toBeUndefined();
            expect(runtime.contextCapture?.resolveNativeObservation?.({ ...view, browserSessionId: 'other' })).toBeUndefined();
            const [target] = runtime.readResourceTargets!();
            expect(target).toMatchObject({ ownerRef: 'session', idle: true,
                root: { owner: { kind: 'browser_sidecar' }, pid: 42, live: true, start: { startTimeMs: 123_450 } } });
            expect(runtime.readProcessRoots!()[0]?.start).toEqual(target?.root.start);
            const reopen = target?.wayBack?.[0];
            expect(reopen).toMatchObject({ label: 'reopen', actionId: 'browser.view.open',
                input: { ...view, target: { kind: 'externalUrl', url: 'https://example.test' } } });
            const reopenCommand = BrowserOpenViewCommandV1Schema.parse(reopen?.input);
            expect(reopenCommand.commandId).not.toBe('open');
            automation.takeOver(view);
            expect(runtime.readResourceTargets!()[0]?.idle).toBe(false);
            automation.handBack(view);
            await target?.root.stop?.();
            expect(runtime.readResourceTargets!()).toEqual([]);
            expect(await runtime.adapter.dispatchCommand(reopenCommand)).toMatchObject({ status: 'dispatched' });
            await expect(target?.root.stop?.()).rejects.toThrow();
            await automation.acquireConfidentiality(view);
            expect(runtime.readResourceTargets!()[0]?.idle).toBe(false);
            await runtime.readResourceTargets!()[0]?.root.stop?.();
            expect(runtime.readResourceTargets!()).toEqual([]);
        } finally { await runtime.dispose?.(); }
        expect(runtime.contextCapture?.resolveNativeObservation?.(view)).toBeUndefined();
    });
    it('reports the supported recovery when Chromium refuses to start as root', async () => {
        const factory = productSource.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux',
            resolveManagedCandidate: async () => managedCandidate(),
            createLaunchOwnerFactory: (input) => createBrowserSidecarLaunchOwnerControlAdapterFactory({
                ...input,
                spawnProcess: (_executable, args) => {
                    expect(args).not.toContain('--no-sandbox');
                    const child = new EventEmitter();
                    const stderr = new PassThrough();
                    const request = new PassThrough();
                    const response = new PassThrough();
                    request.once('data', () => {
                        stderr.write('Running as root without --no-');
                        stderr.end('sandbox is not supported. See https://crbug.com/638180.');
                        child.emit('exit', 1, null);
                    });
                    return Object.assign(child, { pid: 42, stderr, stdio: [null, null, stderr, request, response],
                        kill: () => false });
                },
            }),
        });
        const runtime = await factory({ machineId: 'machine' });
        if (!runtime.ok) throw new Error(runtime.disabledReason);
        try {
            await expect(runtime.adapter.dispatchCommand({
                kind: 'openView', commandId: 'open', browserSessionId: 'session', viewId: 'view', platform: 'web', focus: true,
                target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.test' },
            })).resolves.toMatchObject({ status: 'failed', error: { code: 'browser_root_unsupported',
                message: 'Happier runs as root on this computer. Run it as an ordinary user, then try again.',
            } });
        } finally {
            await runtime.dispose?.();
        }
    });

    it('settles a pending process acquisition before purging a closed Session profile', async () => {
        class StartingProcess extends EventEmitter {
            pid = 42;
            stderr = new PassThrough();
            stdio = [null, null, this.stderr, new PassThrough(), new PassThrough()];
            exited = false;
            kill() {
                queueMicrotask(() => {
                    this.exited = true;
                    this.emit('exit', 0, 'SIGTERM');
                });
                return true;
            }
        }
        const process = new StartingProcess();
        const removed: string[] = [];
        const profileStore = createBrowserProfileStore({
            storageRootDirectory: profileRoot,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: profileRoot }),
            removeDirectory: async (directory) => {
                expect(process.exited).toBe(true);
                removed.push(directory);
            },
        });
        const factory = productSource.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux', profileStore,
            resolveManagedCandidate: async () => managedCandidate(),
            createLaunchOwnerFactory: (input) => createBrowserSidecarLaunchOwnerControlAdapterFactory({
                ...input, spawnProcess: () => process,
            }),
        });
        const runtime = await factory({ machineId: 'machine' });
        expect(runtime.ok).toBe(true);
        if (!runtime.ok) return;
        const opening = runtime.adapter.dispatchCommand({
            kind: 'openView', commandId: 'open', browserSessionId: 'session', viewId: 'view', platform: 'web', focus: true,
            target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.test' },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(profileStore.listProfiles()).toHaveLength(1);
        expect(removed).toEqual([]);
        await expect(profileStore.purgeForSessionDeleted({ sessionId: 'session' })).resolves.toMatchObject({ failedProfileIds: [] });
        await expect(opening).resolves.toMatchObject({ status: 'failed', error: { code: 'adapter_unavailable' } });
        expect(removed).toHaveLength(1);
        expect(profileStore.listProfiles()).toEqual([]);
    });

    it('binds the admitted source without replaying its feature decision', async () => {
        const factory = productSource.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux',
            resolveManagedCandidate: vi.fn(async () => managedCandidate()),
        });
        expect(await factory({ machineId: 'machine_disabled' })).toMatchObject({ ok: true });
    });

    it('stays fail-closed when no managed candidate is installed', async () => {
        const mod = await import('./productSource');

        expect(mod?.createProductBrowserSidecarControlAdapterFactory).toBeTypeOf('function');
        if (!mod?.createProductBrowserSidecarControlAdapterFactory) return;

        const factory = mod.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux',
            
            resolveManagedCandidate: vi.fn(async () => null),
        });

        const result = await factory({ machineId: 'machine_missing' });

        expect(result).toMatchObject({ ok: false, errorCode: 'managed_package_missing' });
    });

    it('leaves a missing managed binary to the dispatch provisioner without installing at factory resolution', async () => {
        const mod = await import('./productSource');

        expect(mod?.createProductBrowserSidecarControlAdapterFactory).toBeTypeOf('function');
        if (!mod?.createProductBrowserSidecarControlAdapterFactory) return;

        const missingThenInstalled = vi
            .fn()
            .mockResolvedValueOnce({
                source: 'managedBrowserPackage' as const,
                discoveryKind: 'managedRuntime' as const,
                available: false as const,
                disabledReason: 'not installed',
            })
            .mockResolvedValueOnce(managedCandidate());
        const installManagedBrowserChromium = vi.spyOn(chromiumInstaller, 'installChromiumForTesting').mockResolvedValue({
            ok: true as const,
            executablePath: '/home/u/.happier/tools/browser-chromium/current/chrome',
            pinnedVersion: '127.0.6533.88',
            integrityDigest: `sha256:${'a'.repeat(64)}`,
        });

        const factory = mod.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux',
            
            resolveManagedCandidate: missingThenInstalled,
        });

        const result = await factory({ machineId: 'machine_lazy' });

        expect(installManagedBrowserChromium).not.toHaveBeenCalled();
        expect(missingThenInstalled).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ ok: false, errorCode: 'managed_package_missing' });
        installManagedBrowserChromium.mockRestore();
    });

    it('stays fail-closed when a managed candidate lacks provenance (never delegates to launch)', async () => {
        const mod = await import('./productSource');

        expect(mod?.createProductBrowserSidecarControlAdapterFactory).toBeTypeOf('function');
        if (!mod?.createProductBrowserSidecarControlAdapterFactory) return;

        const factory = mod.createProductBrowserSidecarControlAdapterFactory({
            platform: 'linux',
            
            resolveManagedCandidate: vi.fn(async () => ({
                source: 'managedBrowserPackage' as const,
                executablePath: '/home/u/.happier/tools/browser-chromium/current/chrome',
                discoveryKind: 'managedRuntime' as const,
                available: true,
            })),
        });

        const result = await factory({ machineId: 'machine_no_provenance' });

        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.errorCode).toBe('binary_resolution_failed');
        }
    });
});
