import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DaemonLocalServiceLauncherSnapshotResponseV1Schema, LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import type { LocalServiceLauncherSnapshotV1 } from '@happier-dev/protocol';

import { createLocalServicesDaemonRuntime } from './runtime';
import { removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerDaemonLocalServicesMachineRpcHandlers } from '@/rpc/handlers/daemonLocalServices';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const observations = vi.hoisted(() => ({ directories: [] as string[], attachments: new Set<string>(), starts: [] as string[], events: [] as string[],
    topologyDirectories: [] as string[],
    failedWatchPath: undefined as string | undefined,
    heldRead: undefined as Readonly<{ path: string; entered(): void; resume: Promise<void> }> | undefined }));
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    // WorkspaceSource reads regular files through an opened handle.
    return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
        const result = await actual.open(...args);
        const held = observations.heldRead;
        if (held && String(args[0]) === held.path) {
            observations.heldRead = undefined;
            held.entered();
            await held.resume;
        }
        return result;
    }, readdir: (...args: Parameters<typeof actual.readdir>) => {
        observations.directories.push(String(args[0]));
        return actual.readdir(...args);
    }, opendir: (...args: Parameters<typeof actual.opendir>) => {
        observations.topologyDirectories.push(String(args[0]));
        return actual.opendir(...args);
    } };
});
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return { ...actual, watch: (...args: Parameters<typeof actual.watch>) => {
        if (String(args[0]) === observations.failedWatchPath) throw Object.assign(new Error(`Watch descriptors unavailable: ${String(args[0])}`),
            { code: 'EMFILE', errno: -24, syscall: 'watch', path: String(args[0]) });
        const watcher = actual.watch(...args);
        const path = String(args[0]);
        observations.attachments.add(path);
        observations.starts.push(path);
        watcher.on('change', (_kind, filename) => observations.events.push(String(filename)));
        watcher.on('close', () => observations.attachments.delete(path));
        return watcher;
    } };
});

function scripts(snapshot: LocalServiceLauncherSnapshotV1) {
    return snapshot.targets.map(target => target.sourceClass?.kind === 'package_script'
        ? `${target.sourceClass.packageName}:${target.sourceClass.scriptName}` : target.id);
}

function declaredWorkspaces(roots: readonly string[]) {
    return { facts: roots.map(path => ({ path })), acceptedWorkspaceRefs: roots.map((rootPath, index) => ({
        id: `workspace-${index}`, serverId: 'home', machineId: 'machine', rootPath, createdAtMs: 1,
    })), diagnostics: [] };
}

describe('Services declaration discovery demand', () => {
    it('releases a cancelled launcher RPC discovery before a new Machine read', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-cancelled-snapshot-')));
        const packageFile = join(root, 'package.json');
        await writeFile(packageFile, JSON.stringify({ name: 'cancelled', packageManager: 'npm@10', scripts: { dev: 'serve' } }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {} });
        registerDaemonLocalServicesMachineRpcHandlers(rpc, { machineId: 'machine', localServicesLauncher: runtime.launcherRoutes });
        const cancellation = new AbortController();
        let release!: () => void;
        let entered!: () => void;
        const resumed = new Promise<void>(resolve => { release = resolve; });
        const held = new Promise<void>(resolve => { entered = resolve; });
        let workspaceRead: Promise<unknown> | undefined;
        let machineRead: Promise<unknown> | undefined;
        try {
            observations.heldRead = { path: packageFile, entered, resume: resumed };
            workspaceRead = rpc.invokeLocal(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
                { machineId: 'machine', scope: 'workspace', workspaceRoot: root }, { signal: cancellation.signal })
                .catch((error: unknown) => error);
            await held;
            cancellation.abort();
            let machineSettled = false;
            machineRead = rpc.invokeLocal(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
                { machineId: 'machine', scope: 'machine' }).then(snapshot => { machineSettled = true; return snapshot; });
            // The retired filesystem boundary remains held throughout this assertion.
            await vi.waitFor(() => expect(machineSettled).toBe(true));
            expect(await machineRead).toMatchObject({ protocolVersion: 1, snapshot: { targets: [] } });
            release();
            expect(await workspaceRead).toMatchObject({ name: 'AbortError' });
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual([]);
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root }))).toEqual(['cancelled:dev']);
        } finally {
            observations.heldRead = undefined;
            release(); cancellation.abort();
            await Promise.allSettled([workspaceRead, machineRead]);
            await runtime.stop(); await rm(root, { recursive: true, force: true });
        }
    });

    it('releases A package demand before B or Machine observation without losing retained scripts', async () => {
        const base = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-current-demand-')));
        const a = join(base, 'a');
        const b = join(base, 'b');
        const writeScripts = (root: string, script: string) => writeFile(join(root, 'package.json'),
            JSON.stringify({ name: root === a ? 'a' : 'b', packageManager: 'npm@10', scripts: { [script]: 'serve' } }));
        for (const root of [a, b]) {
            await mkdir(join(root, 'packages', 'child'), { recursive: true });
            await mkdir(join(root, '.happier'));
            await writeScripts(root, 'dev');
        }
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false,
            inventoryEnabled: () => true, workspaceFacts: () => declaredWorkspaces([a, b]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const machine = new AbortController();
        const first = new AbortController();
        const second = new AbortController();
        const reopened = new AbortController();
        const pending: Promise<unknown>[] = [];
        let publications = 0;
        const unsubscribe = runtime.inventoryRegistry.subscribe(() => { publications++; });
        try {
            pending.push(runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: machine.signal }));
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: a }))).toEqual(['a:dev']);
            pending.push(runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: first.signal,
                launcherScopes: [{ workspaceRoot: a }] }));
            await vi.waitFor(() => expect(observations.attachments.has(join(a, 'packages', 'child'))).toBe(true));
            first.abort();
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: b }))).toEqual(['b:dev']);
            pending.push(runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: second.signal,
                launcherScopes: [{ workspaceRoot: b }] }));
            await vi.waitFor(() => expect(observations.attachments.has(join(b, 'packages', 'child'))).toBe(true));
            await vi.waitFor(() => expect(observations.attachments.has(join(a, 'packages'))).toBe(false));
            // Fixed Machine declarations still observe A, even after its script reader leaves.
            expect(observations.attachments.has(join(a, '.happier'))).toBe(true);
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: b });
            observations.starts.length = 0;
            observations.directories.length = 0;
            observations.events.length = 0;
            publications = 0;
            await writeScripts(a, 'preview');
            await vi.waitFor(() => expect(observations.events).toContain('package.json'));
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: b, discovery: 'cached' });
            expect(observations.starts.filter(path => path.startsWith(join(a, 'packages')))).toHaveLength(0);
            expect(observations.directories.filter(path => path === a || path.startsWith(`${a}/`))).toHaveLength(0);
            expect(publications).toBe(0);
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: a, discovery: 'cached' }))).toEqual(['a:dev']);
            await writeScripts(b, 'start');
            await vi.waitFor(async () => expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: b, discovery: 'cached' })))
                .toEqual(['b:start']));
            pending.push(runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: reopened.signal,
                launcherScopes: [{ workspaceRoot: a }] }));
            await vi.waitFor(async () => expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: a, discovery: 'cached' })))
                .toEqual(['a:preview']));
            second.abort(); reopened.abort();
            await vi.waitFor(() => expect(observations.attachments.has(join(a, 'packages'))
                || observations.attachments.has(join(b, 'packages'))).toBe(false));
        } finally {
            machine.abort(); first.abort(); second.abort(); reopened.abort();
            await Promise.all(pending); unsubscribe(); await runtime.stop(); await rm(base, { recursive: true, force: true });
        }
    });

    it('observes Home package changes without walking or watching unrelated descendants', async () => {
        const base = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-home-workspace-')));
        const home = join(base, 'home');
        const project = join(home, 'project');
        const child = join(project, 'child');
        const unrelated = join(home, 'cache', 'tools', 'deep');
        const manifest = join(home, '.happier', 'project.json');
        const writeManifest = (name: string) => writeFile(manifest, JSON.stringify({ version: 1,
            services: { [name]: { source: { kind: 'command', command: name } } } }));
        const writeScripts = (root: string, name: string, script: string) => writeFile(join(root, 'package.json'),
            JSON.stringify({ name, packageManager: 'npm@10', scripts: { [script]: 'serve' } }));
        await mkdir(child, { recursive: true });
        await mkdir(unrelated, { recursive: true });
        await mkdir(join(home, '.happier'));
        await writeManifest('worker');
        await writeScripts(home, 'home', 'dev');
        await writeScripts(child, 'child', 'dev');
        await writeScripts(unrelated, 'unrelated', 'dev');
        vi.stubEnv('HOME', home);
        vi.stubEnv('USERPROFILE', home);
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false,
            inventoryEnabled: () => true, workspaceFacts: () => declaredWorkspaces([home, project]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let pending: Promise<unknown> | undefined;
        const cached = (root: string) => runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' });
        const insideHome = (path: string) => path === home || path.startsWith(`${home}${sep}`);
        try {
            pending = runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: cancellation.signal,
                launcherScopes: [{ workspaceRoot: home }, { workspaceRoot: project }] });
            await vi.waitFor(async () => {
                expect(scripts(await cached(home))).toContain('home:dev');
                expect(scripts(await cached(project))).toContain('child:dev');
            });
            const expected = [home, join(home, '.happier'), project, child].sort();
            // The first publication follows topology enrollment, so these counts
            // exclude reconciliation work caused by the subsequent writes.
            expect.soft([...observations.attachments].filter(insideHome).sort()).toEqual(expected);
            expect.soft(observations.topologyDirectories.filter(insideHome).sort()).toEqual(expected);
            await writeManifest('jobs');
            await vi.waitFor(async () => expect((await cached(home)).targets.map(target => target.declaration?.selection))
                .toContainEqual({ kind: 'manifest', name: 'jobs' }));
            await writeScripts(home, 'home', 'preview');
            await vi.waitFor(async () => expect(scripts(await cached(home))).toContain('home:preview'));
            await writeScripts(child, 'child', 'start');
            await vi.waitFor(async () => expect(scripts(await cached(project))).toContain('child:start'));
            expect(scripts(await cached(home))).not.toContain('unrelated:dev');
            expect(observations.directories.filter(path => path === join(home, 'cache') || path.startsWith(`${join(home, 'cache')}${sep}`))).toHaveLength(0);
        } finally {
            cancellation.abort();
            await pending;
            await runtime.stop();
            vi.unstubAllEnvs();
            await rm(base, { recursive: true, force: true });
        }
    });

    it('does not turn a Session-only home scope into recursive native observation', async () => {
        const base = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-session-scope-')));
        const home = join(base, 'home');
        const cache = join(home, '.cache', 'tools', 'deep');
        const project = join(home, 'project');
        await mkdir(cache, { recursive: true });
        await mkdir(join(project, '.happier'), { recursive: true });
        await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'project', scripts: { dev: 'serve' } }));
        await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, happySessionId: 'raw-home', cwd: home });
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => ({ facts: [{ path: home }], acceptedWorkspaceRefs: [{ id: 'project', serverId: 'home',
                machineId: 'machine', rootPath: project, createdAtMs: 1 }], diagnostics: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let observing: Promise<unknown> | undefined;
        try {
            await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
            observing = runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: cancellation.signal });
            await vi.waitFor(() => expect(observations.attachments.has(project)).toBe(true));
            observations.starts.length = 0;
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ sessionId: 'raw-home' }))).toEqual(['project:dev']);
            observing = Promise.all([observing, runtime.inventoryRoutes.watchSnapshot({ observationOnly: true,
                signal: cancellation.signal, launcherScopes: [{ sessionId: 'raw-home' }] })]);
            await vi.waitFor(() => expect(observations.starts).toContain(join(project, '.happier')));
            expect(observations.starts.filter(path => path === join(home, '.cache') || path.startsWith(`${home}/.cache/`))).toEqual([]);
        } finally {
            cancellation.abort(); await observing; await runtime.stop(); await removeSessionMarker(legacyPidSessionTrackingKey(process.pid));
            await rm(base, { recursive: true, force: true });
        }
    });

    it('keeps Machine observation proportional to accepted declaration directories, independently of retained Session trees', async () => {
        const base = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-machine-scope-')));
        const retained = join(base, 'home');
        const root = join(base, 'project');
        await mkdir(join(retained, '.cache', 'tools', 'deep'), { recursive: true });
        await mkdir(join(root, 'source', 'deep'), { recursive: true });
        await mkdir(join(root, '.happier'), { recursive: true });
        const manifest = join(root, '.happier', 'project.json');
        await writeFile(manifest, JSON.stringify({ version: 1, services: { worker: { source: { kind: 'command', command: 'worker' } } } }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => ({ facts: [{ path: retained }, { path: root }], acceptedWorkspaceRefs: [{ id: 'project',
                serverId: 'home', machineId: 'machine', rootPath: root, createdAtMs: 1 }], diagnostics: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let observing: Promise<void> | undefined;
        try {
            expect((await runtime.launcherRoutes.getSnapshot({ scope: 'machine' })).targets).toHaveLength(1);
            observations.starts.length = 0;
            observations.directories.length = 0;
            observing = (async () => {
                while (!cancellation.signal.aborted) await runtime.inventoryRoutes.watchSnapshot({
                    sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt, signal: cancellation.signal,
                });
            })();
            await vi.waitFor(() => expect(observations.attachments.has(join(root, '.happier'))).toBe(true));
            expect(observations.starts.filter(path => path === retained || path.startsWith(`${retained}/`))).toEqual([]);
            expect(observations.starts.filter(path => path === join(root, 'source') || path.startsWith(`${root}/source/`))).toEqual([]);
            expect(observations.directories).toEqual([]);
            await writeFile(manifest, JSON.stringify({ version: 1, services: { jobs: { source: { kind: 'command', command: 'jobs' } } } }));
            await vi.waitFor(async () => expect((await runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' }))
                .targets.map(target => target.declaration?.selection)).toEqual([{ kind: 'manifest', name: 'jobs' }]));
            expect(observations.directories).toEqual([]);
        } finally { cancellation.abort(); await observing; await runtime.stop(); await rm(base, { recursive: true, force: true }); }
    });

    it('discovers each requested root once and admits filesystem changes through mounted observation', async () => {
        const directory = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-discovery-')));
        const selected = join(directory, 'selected');
        const sibling = join(directory, 'sibling');
        for (const [root, name] of [[selected, 'selected'], [sibling, 'sibling']] as const) {
            await mkdir(join(root, 'child'), { recursive: true });
            await writeFile(join(root, 'package.json'), JSON.stringify({ name, packageManager: 'npm@10', scripts: { dev: 'serve' } }));
        }
        let failSource = false;
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false,
            inventoryEnabled: () => true, now: () => 1_000,
            workspaceFacts: () => {
                if (failSource) throw new Error('Workspace transport unavailable');
                return declaredWorkspaces([selected, sibling]);
            },
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let observing: Promise<void> | undefined;
        try {
            observations.directories.length = 0;
            const initial = await Promise.all([0, 1].map(() => runtime.launcherRoutes.getSnapshot({ workspaceRoot: selected })));
            for (const snapshot of initial) expect(scripts(snapshot)).toEqual(['selected:dev']);
            expect(observations.directories.filter(path => path === selected)).toHaveLength(1);
            expect.soft(observations.directories.filter(path => path === sibling || path.startsWith(`${sibling}/`))).toHaveLength(0);
            observations.directories.length = 0;
            expect((await runtime.launcherRoutes.getSnapshot({ workspaceRoot: join(directory, 'unadmitted') })).targets).toEqual([]);
            expect(observations.directories).toHaveLength(0);
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: sibling });
            observations.directories.length = 0;
            for (let index = 0; index < 51; index++) {
                expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: index % 2 ? sibling : selected })))
                    .toEqual([index % 2 ? 'sibling:dev' : 'selected:dev']);
            }
            expect(observations.directories).toHaveLength(0);
            failSource = true;
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: selected }))).toEqual(['selected:dev']);
            failSource = false;
            observing = (async () => {
                while (!cancellation.signal.aborted) await runtime.inventoryRoutes.watchSnapshot({
                    sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt, signal: cancellation.signal,
                    launcherScopes: [{ workspaceRoot: selected }, { workspaceRoot: sibling }],
                });
            })();
            await vi.waitFor(() => expect(observations.attachments.has(selected) && observations.attachments.has(sibling)).toBe(true));
            await writeFile(join(selected, 'package.json'), JSON.stringify({ name: 'selected', packageManager: 'npm@10', scripts: { preview: 'serve' } }));
            await vi.waitFor(async () => expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: selected }))).toEqual(['selected:preview']));
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: selected, discovery: 'cached' }))).toEqual(['selected:preview']);
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: sibling, discovery: 'cached' }))).toEqual(['sibling:dev']);
            // Package scripts are Workspace suggestions; Machine Services does not surface them.
            expect((await runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' })).targets).toEqual([]);
            await writeFile(join(selected, 'package.json'), JSON.stringify({ name: 'selected', packageManager: 'npm@10', scripts: {} }));
            await vi.waitFor(async () => expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: selected }))).toEqual([]));
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: selected, discovery: 'cached' }))).toEqual([]);
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: sibling, discovery: 'cached' }))).toEqual(['sibling:dev']);
        } finally { cancellation.abort(); await observing; await runtime.stop(); await rm(directory, { recursive: true, force: true }); }
    });

    it('keeps accepted nested-package identities across scoped reads without traversing siblings', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-qualified-scope-')));
        const selected = join(root, 'web');
        const sibling = join(root, 'other');
        for (const [directory, name] of [[selected, 'web'], [sibling, 'other']] as const) {
            await mkdir(directory);
            await writeFile(join(directory, 'package.json'), JSON.stringify({ name, packageManager: 'npm@10', scripts: { dev: 'serve' } }));
        }
        const workspace = { id: 'accepted', serverId: 'home', machineId: 'machine', rootPath: root, createdAtMs: 1 };
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => ({ facts: [{ id: workspace.id, path: root }], acceptedWorkspaceRefs: [workspace], diagnostics: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        try {
            const workspaceSnapshot = await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            const before = workspaceSnapshot.targets.find(target => target.cwd === selected);
            expect(before?.declaration?.workspaceRefId).toBe(workspace.id);
            observations.directories.length = 0;
            const scoped = await runtime.launcherRoutes.getSnapshot({ workspaceRoot: selected });
            expect(scoped.targets).toHaveLength(1);
            expect(scoped.targets[0]).toMatchObject({ id: before!.id, declaration: before!.declaration });
            expect(observations.directories.filter(directory => directory === root || directory === sibling || directory.startsWith(`${sibling}/`))).toHaveLength(0);
        } finally { await runtime.stop(); await rm(root, { recursive: true, force: true }); }
    });

    it('watches declarations only for mounted demand and ignores unrelated file changes', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-watch-')));
        await mkdir(join(root, 'node_modules', 'dependency'), { recursive: true });
        await writeFile(join(root, 'README.md'), 'initial');
        await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'watched', packageManager: 'npm@10', scripts: { dev: 'serve' } }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false,
            inventoryEnabled: () => true, workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        const otherCancellation = new AbortController();
        let watch: Promise<unknown> | undefined;
        let otherWatch: Promise<unknown> | undefined;
        try {
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            expect(observations.attachments.has(root)).toBe(false);
            const readsBeforeMount = observations.directories.filter(path => path === root).length;
            const cursor = runtime.inventoryRegistry.getSnapshot().generatedAt;
            watch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: cursor, signal: cancellation.signal,
                launcherScopes: [{ workspaceRoot: root }] });
            await vi.waitFor(() => expect(observations.attachments.has(root)).toBe(true));
            await vi.waitFor(() => expect(observations.directories.filter(path => path === root).length).toBeGreaterThan(readsBeforeMount));
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            expect([...observations.attachments].filter(path => path.startsWith(join(root, 'node_modules')))).toHaveLength(0);
            otherWatch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: cursor, signal: otherCancellation.signal,
                launcherScopes: [{ workspaceRoot: root }] });
            await vi.waitFor(() => expect(runtime.inventoryRoutes.watcherCount()).toBe(2));
            cancellation.abort();
            await expect(watch).resolves.toMatchObject({ changed: false });
            expect(observations.attachments.has(root)).toBe(true);
            observations.directories.length = 0;
            observations.events.length = 0;
            await writeFile(join(root, 'README.md'), 'unrelated');
            await vi.waitFor(() => expect(observations.events).toContain('README.md'));
            expect(observations.directories).toHaveLength(0);
            observations.events.length = 0;
            await rm(join(root, 'README.md'));
            await vi.waitFor(() => expect(observations.events).toContain('README.md'));
            expect(observations.directories).toHaveLength(0);
            await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'watched', packageManager: 'npm@10', scripts: { preview: 'serve' } }));
            await expect(otherWatch).resolves.toMatchObject({ changed: true });
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual(['watched:preview']);
            await vi.waitFor(() => expect(observations.attachments.has(root)).toBe(false));
            observations.directories.length = 0;
            await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'watched', packageManager: 'npm@10', scripts: { start: 'serve' } }));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(observations.directories).toHaveLength(0);
            // A new mounted watch reconciles the detached interval before it parks.
            watch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: otherCancellation.signal, launcherScopes: [{ workspaceRoot: root }] });
            await expect(watch).resolves.toMatchObject({ changed: true });
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual(['watched:start']);
        } finally { cancellation.abort(); otherCancellation.abort(); await Promise.all([watch, otherWatch]); await runtime.stop(); await rm(root, { recursive: true, force: true }); }
    });

    it('wakes a parked Workspace launcher watch when only its port declaration changes', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-port-watch-')));
        await mkdir(join(root, '.happier'));
        const path = join(root, '.happier/project.json');
        const writePorts = (slots: number) => writeFile(path, JSON.stringify({ version: 1, worktreePorts: { enabled: true, slots } }));
        await writePorts(1);
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false,
            inventoryEnabled: () => true, workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let watch: Promise<unknown> | undefined;
        try {
            const baseline = await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            expect(baseline.worktreePorts?.declaredSlots).toBe(1);
            let result: Awaited<ReturnType<typeof runtime.inventoryRoutes.watchLauncherSnapshot>> | undefined;
            watch = runtime.inventoryRoutes.watchLauncherSnapshot({
                targets: baseline.targets, worktreePorts: baseline.worktreePorts, signal: cancellation.signal,
                launcherScopes: [{ workspaceRoot: root }],
                readSnapshot: () => runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }),
            }).then(value => { result = value; });
            await vi.waitFor(() => expect(observations.attachments.has(root)).toBe(true));
            await writePorts(2);
            await vi.waitFor(() => expect(result).toMatchObject({ changed: true, snapshot: {
                targets: baseline.targets, worktreePorts: { declaredSlots: 2 },
            } }));
        } finally {
            cancellation.abort();
            await watch;
            await runtime.stop();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('shares a canonical attachment across logical aliases and admits every alias before publishing', async () => {
        const base = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-alias-')));
        const root = join(base, 'actual');
        const alias = join(base, 'alias');
        await mkdir(join(root, '.happier'), { recursive: true });
        const manifest = join(root, '.happier', 'project.json');
        await writeFile(manifest, JSON.stringify({ version: 1, services: { worker: { source: { kind: 'command', command: 'worker' } } } }));
        await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
        const refs = [root, alias].map((rootPath, index) => ({ id: `workspace-${index}`, serverId: 'home', machineId: 'machine', rootPath, createdAtMs: 1 }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => ({ facts: refs.map(ref => ({ id: ref.id, path: ref.rootPath })), acceptedWorkspaceRefs: refs, diagnostics: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let watch: Promise<unknown> | undefined;
        try {
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: alias });
            const readsBeforeMount = observations.directories.filter(path => path === root).length;
            observations.starts.length = 0;
            watch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: cancellation.signal, launcherScopes: [{ workspaceRoot: root }, { workspaceRoot: alias }] });
            await vi.waitFor(() => expect(observations.attachments.has(join(root, '.happier'))).toBe(true));
            await vi.waitFor(() => expect(observations.directories.filter(path => path === root).length).toBeGreaterThan(readsBeforeMount));
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            expect(observations.starts.filter(path => path === root)).toHaveLength(1);
            expect(observations.starts.filter(path => path === alias)).toHaveLength(0);
            await writeFile(manifest, JSON.stringify({ version: 1, services: { jobs: { source: { kind: 'command', command: 'jobs' } } } }));
            await expect(watch).resolves.toMatchObject({ changed: true });
            for (const workspaceRoot of [root, alias]) {
                const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ workspaceRoot, discovery: 'cached' }));
                expect(snapshot.targets.map(target => target.declaration?.selection)).toEqual([{ kind: 'manifest', name: 'jobs' }]);
            }
        } finally { cancellation.abort(); await watch; await runtime.stop(); await rm(base, { recursive: true, force: true }); }
    });

    it('observes contained declaration symlink targets and replacement without reading unrelated targets', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-definition-alias-')));
        const hidden = join(root, 'node_modules', 'templates');
        await mkdir(hidden, { recursive: true });
        const target = join(hidden, 'source.json');
        const replacementTarget = join(hidden, 'replacement.json');
        const packageFile = join(root, 'package.json');
        const writeScript = (file: string, name: string) => writeFile(file, JSON.stringify({ name: 'alias', packageManager: 'npm@10', scripts: { [name]: 'serve' } }));
        await writeScript(target, 'dev');
        await symlink(target, packageFile);
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let pending: Promise<unknown> | undefined;
        const mount = () => runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
            signal: cancellation.signal, launcherScopes: [{ workspaceRoot: root }] });
        try {
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            const readsBeforeMount = observations.directories.filter(path => path === root).length;
            pending = mount();
            await vi.waitFor(() => expect(observations.attachments.has(hidden)).toBe(true));
            await vi.waitFor(() => expect(observations.directories.filter(path => path === root).length).toBeGreaterThan(readsBeforeMount));
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            observations.directories.length = 0;
            await writeScript(join(hidden, 'unrelated.json'), 'start');
            expect(observations.directories).toHaveLength(0);
            await writeScript(target, 'preview');
            await expect(pending).resolves.toMatchObject({ changed: true });
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual(['alias:preview']);
            pending = mount();
            await vi.waitFor(() => expect(observations.attachments.has(hidden)).toBe(true));
            await writeScript(replacementTarget, 'start');
            const replacement = join(root, 'replacement');
            await symlink(replacementTarget, replacement);
            await rename(replacement, packageFile);
            await expect(pending).resolves.toMatchObject({ changed: true });
            pending = mount();
            await vi.waitFor(() => expect(observations.attachments.has(hidden)).toBe(true));
            await writeScript(replacementTarget, 'serve');
            await expect(pending).resolves.toMatchObject({ changed: true });
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual(['alias:serve']);
        } finally { cancellation.abort(); await pending; await runtime.stop(); await rm(root, { recursive: true, force: true }); }
    });

    it('restores a declaration after its symlink target is recreated while the launcher stays mounted', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-recreated-declaration-')));
        const hidden = join(root, 'node_modules', 'templates');
        const target = join(hidden, 'source.json');
        await mkdir(hidden, { recursive: true });
        const writeScript = (name: string) => writeFile(target, JSON.stringify({
            name: 'recreated', packageManager: 'npm@10', scripts: { [name]: 'serve' },
        }));
        await writeScript('dev');
        await symlink(join('node_modules', 'templates', 'source.json'), join(root, 'package.json'), 'file');
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        const mounted = runtime.inventoryRoutes.watchSnapshot({ observationOnly: true, signal: cancellation.signal,
            launcherScopes: [{ workspaceRoot: root }] });
        const readScripts = async () => scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }));
        try {
            await vi.waitFor(async () => expect(await readScripts()).toEqual(['recreated:dev']));
            await rm(target);
            await vi.waitFor(async () => expect(await readScripts()).toEqual([]));
            await writeScript('preview');
            await vi.waitFor(async () => expect(await readScripts()).toEqual(['recreated:preview']));
        } finally { cancellation.abort(); await mounted; await runtime.stop(); await rm(root, { recursive: true, force: true }); }
    });

    it('pushes a recreated symlink target after the launcher renews its watch with an empty list', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-renewed-alias-')));
        const hidden = join(root, 'node_modules', 'templates');
        const target = join(hidden, 'source.json');
        await mkdir(hidden, { recursive: true });
        const writeScript = (name: string) => writeFile(target, JSON.stringify({
            name: 'recreated', packageManager: 'npm@10', scripts: { [name]: 'serve' },
        }));
        await writeScript('dev');
        await symlink(join('node_modules', 'templates', 'source.json'), join(root, 'package.json'), 'file');
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {} });
        registerDaemonLocalServicesMachineRpcHandlers(rpc, { machineId: 'machine', localServicesLauncher: runtime.launcherRoutes,
            localServicesInventory: runtime.inventoryRoutes });
        const cancellation = new AbortController();
        const request = { scope: 'workspace', workspaceRoot: root } as const;
        const read = () => rpc.invokeLocal(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT, { machineId: 'machine', ...request });
        const watch = (targets: LocalServiceLauncherSnapshotV1['targets']) =>
            rpc.invokeLocal(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH, {
                machineId: 'machine', launcherProjection: { request, targets },
            }, { signal: cancellation.signal });
        let pending: Promise<unknown> | undefined;
        try {
            const initial = await read();
            expect(initial).toMatchObject({ protocolVersion: 1, snapshot: { targets: [expect.objectContaining({
                sourceClass: expect.objectContaining({ scriptName: 'dev' }),
            })] } });
            const { snapshot: { targets } } = DaemonLocalServiceLauncherSnapshotResponseV1Schema.parse(initial);
            pending = watch(targets);
            await vi.waitFor(() => expect(observations.attachments.has(hidden)).toBe(true));
            await rename(target, join(hidden, 'removed.json'));
            await expect(pending).resolves.toMatchObject({ protocolVersion: 1, changed: true, snapshot: { targets: [] } });
            await vi.waitFor(() => expect(observations.attachments.has(hidden)).toBe(false));

            const previousReads = observations.directories.filter(path => path === root).length;
            let restored: unknown;
            pending = watch([]).then(result => { restored = result; });
            await vi.waitFor(() => expect(observations.directories.filter(path => path === root).length).toBeGreaterThan(previousReads));
            await writeScript('preview');
            await vi.waitFor(() => expect(restored).toMatchObject({ protocolVersion: 1, changed: true, snapshot: {
                targets: [expect.objectContaining({ sourceClass: expect.objectContaining({ scriptName: 'preview' }) })],
            } }));
            await expect(read()).resolves.toMatchObject({ snapshot: {
                targets: [expect.objectContaining({ sourceClass: expect.objectContaining({ scriptName: 'preview' }) })],
            } });
        } finally {
            cancellation.abort();
            await Promise.allSettled([pending]);
            await runtime.stop();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('retires a held declaration read with the last viewer and reconciles for a new viewer', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-retirement-')));
        const packageFile = join(root, 'package.json');
        const writeScript = (script: string) => writeFile(packageFile, JSON.stringify({ name: 'retirement', packageManager: 'npm@10', scripts: { [script]: 'serve' } }));
        await writeScript('dev');
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let watch: Promise<unknown> | undefined;
        let release!: () => void;
        let entered!: () => void;
        let freshRead: Promise<LocalServiceLauncherSnapshotV1> | undefined;
        const reconnect = new AbortController();
        let reconnectWatch: Promise<unknown> | undefined;
        const resumed = new Promise<void>(resolve => { release = resolve; });
        const held = new Promise<void>(resolve => { entered = resolve; });
        let publications = 0;
        const unsubscribe = runtime.inventoryRegistry.subscribe(() => { publications++; });
        try {
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            const readsBeforeMount = observations.directories.filter(path => path === root).length;
            watch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: cancellation.signal, launcherScopes: [{ workspaceRoot: root }] });
            await vi.waitFor(() => expect(observations.attachments.has(root)).toBe(true));
            await vi.waitFor(() => expect(observations.directories.filter(path => path === root).length).toBeGreaterThan(readsBeforeMount));
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            publications = 0;
            observations.heldRead = { path: packageFile, entered, resume: resumed };
            await writeScript('preview');
            await held;
            cancellation.abort();
            await expect(watch).resolves.toMatchObject({ changed: false });
            await writeScript('start');
            expect(publications).toBe(0);
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual(['retirement:dev']);
            // The retired filesystem read remains held: a new viewer must be
            // able to obtain fresh data without waiting for that old demand.
            reconnectWatch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: reconnect.signal, launcherScopes: [{ workspaceRoot: root }] });
            await expect(reconnectWatch).resolves.toMatchObject({ changed: true });
            freshRead = runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            expect(scripts(await freshRead)).toEqual(['retirement:start']);
            release();
        } finally {
            observations.heldRead = undefined;
            release(); cancellation.abort(); reconnect.abort(); await Promise.all([watch, freshRead, reconnectWatch]); unsubscribe(); await runtime.stop(); await rm(root, { recursive: true, force: true });
        }
    });

    it('observes existing declarations beside a missing workspace ancestry and recovers its creation from events', async () => {
        const base = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-missing-root-')));
        const root = join(base, 'existing');
        const missing = join(base, 'removed', 'nested', 'workspace');
        await mkdir(root);
        await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'existing', packageManager: 'npm@10', scripts: { dev: 'serve' } }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => declaredWorkspaces([root, missing]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let pending: Promise<unknown> | undefined;
        try {
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            // Session facts and plain reads own no recursive observation. The
            // mounted Workspace scope admits this missing package-discovery root.
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: missing });
            pending = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: cancellation.signal, launcherScopes: [{ workspaceRoot: root }, { workspaceRoot: missing }] });
            await vi.waitFor(() => expect(observations.attachments.has(root)
                || runtime.inventoryRegistry.getSnapshot().diagnostics.length > 0).toBe(true));
            expect(runtime.inventoryRegistry.getSnapshot().diagnostics).toEqual([]);
            expect(observations.attachments.has(root)).toBe(true);
            await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'existing', packageManager: 'npm@10', scripts: { preview: 'serve' } }));
            await expect(pending).resolves.toMatchObject({ changed: true });
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual(['existing:preview']);
            pending = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: cancellation.signal, launcherScopes: [{ workspaceRoot: root }, { workspaceRoot: missing }] });
            await vi.waitFor(() => expect(observations.attachments.has(root)).toBe(true));
            await mkdir(missing, { recursive: true });
            await writeFile(join(missing, 'package.json'), JSON.stringify({ name: 'restored', packageManager: 'npm@10', scripts: { dev: 'serve' } }));
            await vi.waitFor(async () => expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: missing, discovery: 'cached' })))
                .toEqual(['restored:dev']));
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual(['existing:preview']);
            await expect(pending).resolves.toMatchObject({ changed: true });
            expect(runtime.inventoryRegistry.getSnapshot().diagnostics).toEqual([]);
        } finally { cancellation.abort(); await pending; await runtime.stop(); await rm(base, { recursive: true, force: true }); }
    });

    it('surfaces declaration observation loss without invalidating native facts and recovers on a fresh read', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-watch-unavailable-')));
        await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'recovery', packageManager: 'npm@10', scripts: { dev: 'serve' } }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let pending: Promise<unknown> | undefined;
        try {
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            const before = runtime.inventoryRegistry.getSnapshot();
            observations.failedWatchPath = root;
            pending = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: before.generatedAt, signal: cancellation.signal });
            await expect(pending).resolves.toMatchObject({ changed: true });
            expect(runtime.inventoryRegistry.getSnapshot()).toMatchObject({ refreshState: before.refreshState, entries: before.entries,
                diagnostics: [expect.objectContaining({ code: 'local_services_declaration_observation_unavailable', severity: 'warning' })] });
            expect(runtime.inventoryRegistry.getSnapshot().diagnostics[0]).toMatchObject({ message: expect.stringContaining('EMFILE') });
            expect(JSON.parse(runtime.inventoryRegistry.getSnapshot().diagnostics[0]!.message!)).toEqual({
                role: 'project_root', root, class: 'Error', code: 'EMFILE', errno: -24, syscall: 'watch',
            });
            await runtime.refreshInventoryNow();
            expect(runtime.inventoryRegistry.getSnapshot().diagnostics).toContainEqual(
                expect.objectContaining({ code: 'local_services_declaration_observation_unavailable', message: expect.stringContaining('EMFILE') }));
            observations.failedWatchPath = undefined;
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root }))).toEqual(['recovery:dev']);
            pending = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt, signal: cancellation.signal });
            // Recovery is a material diagnostic change: it answers the parked
            // watch and releases that demand, rather than leaving an attachment.
            await expect(pending).resolves.toMatchObject({ changed: true });
            expect(runtime.inventoryRegistry.getSnapshot().diagnostics).toEqual([]);
        } finally { observations.failedWatchPath = undefined; cancellation.abort(); await pending; await runtime.stop(); await rm(root, { recursive: true, force: true }); }
    });

    it('does no idle rediscovery or watch renewal and reconciles declarations after reconnect', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-services-renewal-')));
        await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'renewal', packageManager: 'npm@10', scripts: { dev: 'serve' } }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine', startLoop: false, inventoryEnabled: () => true,
            now: () => 1_000, workspaceFacts: () => declaredWorkspaces([root]),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        let cancellation = new AbortController();
        let pending: Promise<unknown> | undefined;
        let publications = 0;
        const unsubscribe = runtime.inventoryRegistry.subscribe(() => { publications++; });
        try {
            await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            observations.directories.length = 0;
            publications = 0;
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            let replies = 0;
            pending = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: cancellation.signal, launcherScopes: [{ workspaceRoot: root }] }).then(reply => { replies++; return reply; });
            await vi.waitFor(() => expect(observations.directories.filter(path => path === root)).toHaveLength(1));
            observations.directories.length = 0;
            await vi.advanceTimersByTimeAsync(600_000);
            expect(replies).toBe(0);
            expect(observations.directories).toHaveLength(0);
            expect(publications).toBe(0);
            expect(vi.getTimerCount()).toBe(0);
            cancellation.abort();
            await expect(pending).resolves.toMatchObject({ changed: false });
            await vi.waitFor(() => expect(observations.attachments.has(root)).toBe(false));
            await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'renewal', packageManager: 'npm@10', scripts: { preview: 'serve' } }));
            cancellation = new AbortController();
            pending = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: cancellation.signal, launcherScopes: [{ workspaceRoot: root }] });
            await expect(pending).resolves.toMatchObject({ changed: true });
            expect(scripts(await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))).toEqual(['renewal:preview']);
        } finally { cancellation.abort(); await pending; unsubscribe(); await runtime.stop(); vi.useRealTimers(); await rm(root, { recursive: true, force: true }); }
    });
});
