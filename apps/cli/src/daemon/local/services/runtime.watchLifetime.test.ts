import { listenerAdapter, listenerResourceId, observeListener } from '@happier-dev/plugins-machine-services/manifest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const native = vi.hoisted(() => ({ starts: [] as string[], closes: [] as string[] }));
// Count real OS watch enrollments, retaining the production discovery and lifecycle.
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return { ...actual, watch: (...args: Parameters<typeof actual.watch>) => {
        const path = String(args[0]);
        const watcher = actual.watch(...args);
        native.starts.push(path);
        watcher.on('close', () => native.closes.push(path));
        return watcher;
    } };
});

import { createLocalServicesDaemonRuntime } from './runtime';

it('keeps declaration observation enrolled across value replies until the subscribed consumer leaves', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-lifetime-')));
    await mkdir(join(root, '.happier'));
    const manifest = join(root, '.happier', 'project.json');
    const document = (name: string) => JSON.stringify({ version: 1,
        services: { [name]: { source: { kind: 'command', command: name } } } });
    await writeFile(manifest, document('before'));
    const workspace = { id: 'workspace', serverId: 'home', machineId: 'machine', rootPath: root, createdAtMs: 1 };
    const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false,
        inventoryEnabled: () => true,
        workspaceFacts: () => ({ facts: [{ id: workspace.id, path: root }], acceptedWorkspaceRefs: [workspace], diagnostics: [] }),
        scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
    const subscribed = new AbortController();
    let observation: Promise<unknown> | undefined;
    let reply: Promise<unknown> | undefined;
    try {
        await runtime.inventoryRoutes.getSnapshot();
        observation = runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: subscribed.signal });
        await vi.waitFor(() => expect(native.starts.some(path => path.startsWith(root))).toBe(true));
        // Let the initial reconciliation finish before measuring stable enrollment.
        await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
        native.starts.length = 0;
        native.closes.length = 0;
        for (let index = 0; index < 8; index++) {
            reply = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: subscribed.signal });
            await vi.waitFor(() => expect(runtime.inventoryRoutes.watcherCount()).toBe(2));
            runtime.inventoryRegistry.invalidate();
            await expect(reply).resolves.toMatchObject({ changed: true });
            // This is the network re-arm gap: no value RPC remains outstanding.
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(runtime.inventoryRoutes.watcherCount()).toBe(1);
        }
        expect(native.closes).toHaveLength(0);
        expect(native.starts).toHaveLength(0);
        reply = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
            signal: subscribed.signal });
        await writeFile(manifest, document('after'));
        await expect(reply).resolves.toMatchObject({ changed: true });
        const changed = await runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' });
        expect(changed.targets.map(target => target.declaration?.selection)).toEqual([{ kind: 'manifest', name: 'after' }]);
        expect(native.closes).toHaveLength(0);
        expect(native.starts).toHaveLength(0);
        subscribed.abort();
        await observation;
        await vi.waitFor(() => expect(native.closes.length).toBeGreaterThan(0));
        expect(runtime.inventoryRoutes.watcherCount()).toBe(0);
    } finally {
        subscribed.abort();
        await Promise.all([observation, reply]);
        await runtime.stop();
        await rm(root, { recursive: true, force: true });
    }
});

it('scans only sockets for a saved listener watch except while a full inventory page is mounted', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-listener-demand-')));
    await mkdir(join(root, '.happier'));
    await writeFile(join(root, '.happier', 'project.json'), '{"version":1,"services":{}}');
    const workspace = { id: 'workspace', serverId: 'home', machineId: 'machine', rootPath: root, createdAtMs: 1 };
    const workspaceFacts = vi.fn(() => ({ facts: [{ id: workspace.id, path: root }], acceptedWorkspaceRefs: [workspace], diagnostics: [] }));
    const features = FeaturesResponseSchema.parse({
        features: { localServices: { enabled: true, inventory: { enabled: true } } }, capabilities: {},
    });
    const resolveServerFeaturesSnapshot = vi.fn(() => ({ status: 'ready' as const, features }));
    const readProcessFacts = vi.fn(async () => new Map());
    const socket = { protocol: 'tcp' as const, address: '127.0.0.1', port: 5173 };
    let listeners = [socket];
    const scan = vi.fn(async () => ({ listeners, processes: new Map(), workspaces: [], diagnostics: [], readProcessFacts }));
    const interval = 10_000;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', refreshIntervalMs: interval,
        workspaceFacts, resolveServerFeaturesSnapshot, scan });
    const listenerInventory = runtime.inventoryRoutes.listenerInventory;
    const phases: string[] = [];
    let watch: Awaited<ReturnType<typeof observeListener>> | undefined;
    const page = new AbortController();
    let observation: Promise<unknown> | undefined;
    function counts() {
        return { scans: scan.mock.calls.length, processes: readProcessFacts.mock.calls.length,
            workspaces: workspaceFacts.mock.calls.length, features: resolveServerFeaturesSnapshot.mock.calls.length,
            watched: native.starts.filter(path => path.startsWith(root)).length,
            closed: native.closes.filter(path => path.startsWith(root)).length };
    }
    const tick = async () => {
        const before = counts();
        await vi.advanceTimersByTimeAsync(interval);
        const after = counts();
        return { scans: after.scans - before.scans, processes: after.processes - before.processes,
            workspaces: after.workspaces - before.workspaces, features: after.features - before.features,
            watched: after.watched - before.watched, closed: after.closed - before.closed };
    };
    const socketsOnly = { scans: 1, processes: 0, workspaces: 0, features: 0, watched: 0, closed: 0 };
    try {
        watch = await observeListener({ adapter: listenerAdapter, nativeResourceId: listenerResourceId(socket) },
            value => phases.push(value.phase), listenerInventory);
        expect(phases).toEqual(['running']);
        listeners = [];
        expect(await tick()).toEqual(socketsOnly);
        expect(phases).toEqual(['running', 'stopped']);
        expect(counts().watched).toBe(0);
        observation = runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: page.signal });
        await vi.waitFor(() => expect(counts().watched).toBeGreaterThan(0));
        await runtime.inventoryRoutes.getSnapshot();
        expect(await tick()).toEqual({ scans: 1, processes: 1, workspaces: 1, features: 1, watched: 0, closed: 0 });
        page.abort();
        await observation;
        await vi.waitFor(() => expect(counts().closed).toBe(counts().watched));
        listeners = [socket];
        expect(await tick()).toEqual(socketsOnly);
        expect(phases).toEqual(['running', 'stopped', 'running']);
    } finally {
        page.abort();
        await observation;
        await watch?.dispose();
        await runtime.stop();
        vi.useRealTimers();
        await rm(root, { recursive: true, force: true });
    }
});

it('recovers a saved listener watch when Home features become available without an inventory page', async () => {
    const features = FeaturesResponseSchema.parse({
        features: { localServices: { enabled: true, inventory: { enabled: true } } }, capabilities: {},
    });
    let homeReachable = false;
    const resolveServerFeaturesSnapshot = async () => homeReachable ? { status: 'ready' as const, features } : undefined;
    const socket = { protocol: 'tcp' as const, address: '127.0.0.1', port: 5173 };
    const interval = 10_000;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', refreshIntervalMs: interval,
        resolveServerFeaturesSnapshot,
        scan: async () => ({ listeners: [socket], processes: new Map(), workspaces: [], diagnostics: [] }) });
    const phases: string[] = [];
    let watch: Awaited<ReturnType<typeof observeListener>> | undefined;
    try {
        watch = await observeListener({ adapter: listenerAdapter, nativeResourceId: listenerResourceId(socket) },
            value => phases.push(value.phase), runtime.inventoryRoutes.listenerInventory);
        expect(phases).toEqual(['unknown']);
        await vi.advanceTimersByTimeAsync(interval);
        expect(phases).toEqual(['unknown']);

        homeReachable = true;
        await vi.advanceTimersByTimeAsync(interval);
        expect(phases).toEqual(['unknown', 'running']);
    } finally {
        await watch?.dispose();
        await runtime.stop();
        vi.useRealTimers();
    }
});
