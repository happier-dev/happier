import { readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { runAppBootSequence, type AppBootReadyState } from './runAppBootSequence';

const UI_ROOT = resolve(__dirname, '../..');
const SOURCES_ROOT = resolve(__dirname, '..');

type Deferred<T> = Readonly<{
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
}>;

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 8; i += 1) {
        await Promise.resolve();
    }
}

function resolveLocal(fromFile: string, spec: string): string | null {
    let base: string;
    if (spec.startsWith('@/')) base = resolve(SOURCES_ROOT, spec.slice(2));
    else if (spec.startsWith('.')) base = resolve(dirname(fromFile), spec);
    else return null;
    for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.web.ts`,
        `${base}.web.tsx`,
        `${base}.js`,
        `${base}.cjs`,
        resolve(base, 'index.ts'),
        resolve(base, 'index.tsx'),
    ]) {
        try {
            if (statSync(candidate).isFile()) return candidate;
        } catch {
            // ignore missing candidates
        }
    }
    return null;
}

function collectStaticLocalGraph(entryFile: string): Set<string> {
    const visited = new Set<string>();
    const queue = [resolve(entryFile)];
    const re = /^\s*import\s+['"]([^'"]+)['"]|^\s*import\s+(?!type\b)[\s\S]*?\s+from\s+['"]([^'"]+)['"]|^\s*export\s+(?!type\b)[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm;
    while (queue.length > 0) {
        const file = queue.pop()!;
        if (visited.has(file)) continue;
        visited.add(file);
        const src = readFileSync(file, 'utf8');
        for (const match of src.matchAll(re)) {
            const spec = match[1] || match[2] || match[3];
            if (!spec) continue;
            const brace = match[0].match(/\{([\s\S]*?)\}/);
            if (brace) {
                const parts = brace[1]!.split(',').map((p) => p.trim()).filter(Boolean);
                if (parts.length > 0 && parts.every((p) => /^type\s+/.test(p))) continue;
            }
            const next = resolveLocal(file, spec);
            if (next && !visited.has(next)) queue.push(next);
        }
    }
    return new Set([...visited].map((f) => relative(SOURCES_ROOT, f).replaceAll('\\', '/')));
}

const CREDENTIALS: AuthCredentials = { token: 'token-b2', secret: 'secret-b2' };

describe('B2 web boot waterfall & pre-React boot invariants', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('never starts credential-dependent restoreSync before credentials resolve even when drafts and crypto are ready', async () => {
        const credentials = createDeferred<AuthCredentials | null>();
        const events: string[] = [];
        const ready: AppBootReadyState[] = [];

        const run = runAppBootSequence({
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: () => credentials.promise,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => { events.push('drafts-done'); },
            prepareTranslations: async () => { events.push('translations'); },
            restoreSync: async () => { events.push('restore-sync'); },
            onReady: (state) => {
                events.push('ready');
                ready.push(state);
            },
        });

        await flushMicrotasks();
        expect(events).toEqual(['drafts-done']);
        expect(ready).toEqual([]);

        credentials.resolve(CREDENTIALS);
        await run;
        expect(events).toEqual(['drafts-done', 'restore-sync', 'translations', 'ready']);
        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
    });

    it('starts credential-resolved restoreSync and prepareTranslations without blocking behind slow prepareSessionDrafts or sodiumReady', async () => {
        const drafts = createDeferred<void>();
        const sodium = createDeferred<void>();
        const translations = createDeferred<void>();
        const events: string[] = [];
        const ready: AppBootReadyState[] = [];

        const run = runAppBootSequence({
            loadFonts: async () => {},
            sodiumReady: sodium.promise,
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: () => drafts.promise,
            prepareTranslations: () => {
                events.push('translations-started');
                return translations.promise;
            },
            restoreSync: async () => {
                events.push('restore-started');
            },
            onReady: (state) => {
                events.push('ready');
                ready.push(state);
            },
        });

        await flushMicrotasks();
        expect(events).toEqual(['restore-started', 'translations-started']);
        expect(ready).toEqual([]);

        translations.resolve();
        await flushMicrotasks();
        expect(ready).toEqual([]);

        drafts.resolve();
        await flushMicrotasks();
        expect(ready).toEqual([]);

        sodium.resolve();
        await run;
        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
    });

    it('keeps syncEngine and storage off bootWebRuntime static graph so mountRouter is never blocked behind syncEngine parse', () => {
        const graph = collectStaticLocalGraph(resolve(SOURCES_ROOT, 'boot/bootWebRuntime.ts'));
        expect(graph.has('unistyles.ts')).toBe(true);
        expect(graph.has('sync/syncEngine.ts')).toBe(false);
        expect(graph.has('sync/domains/state/storage.ts')).toBe(false);
        expect(graph.has('sync/api/session/apiSocket.ts')).toBe(false);
    });

    it('keeps localHydration, storage, and unistyles off connectionManager static graph while registering localHydration in root _layout before restore', () => {
        const connectionGraph = collectStaticLocalGraph(resolve(SOURCES_ROOT, 'sync/runtime/orchestration/connectionManager.ts'));
        expect(connectionGraph.has('sync/localHydration.ts')).toBe(false);
        expect(connectionGraph.has('sync/domains/state/storage.ts')).toBe(false);
        expect(connectionGraph.has('sync/domains/state/storageStore.ts')).toBe(false);
        for (const relFile of connectionGraph) {
            const src = readFileSync(resolve(SOURCES_ROOT, relFile), 'utf8');
            expect(src, `${relFile} imported react-native-unistyles via connectionManager.ts`).not.toContain('react-native-unistyles');
        }
        const layoutSource = readFileSync(resolve(SOURCES_ROOT, 'app/_layout.tsx'), 'utf8');
        expect(layoutSource).toMatch(/^\s*import\s+['"]@\/sync\/localHydration['"];?/m);
    });

    it('starts syncEngine load in parallel with bootWebRuntime in web index.ts without awaiting syncEngine before mountRouter', () => {
        const indexSource = readFileSync(resolve(UI_ROOT, 'index.ts'), 'utf8');
        expect(indexSource).toContain("import('./sources/boot/bootWebRuntime')");
        expect(indexSource).toContain("import('./sources/sync/syncEngine')");
        expect(indexSource).toMatch(/webRuntimeBoot\s*=\s*import\(['"]\.\/sources\/boot\/bootWebRuntime['"]\)/);
    });

    it('allows synchronous local hydration while syncEngine is loading and joins async syncRestore once registered', async () => {
        vi.resetModules();
        const syncModule = await import('@/sync/sync');
        const registryModule = await import('@/sync/syncLocalHydratorRegistry');

        const localHydrateSpy = vi.fn();
        registryModule.registerSyncLocalHydrator(localHydrateSpy);
        syncModule.markSyncRuntimeLoading();

        expect(syncModule.isSyncRuntimeLoading()).toBe(true);

        syncModule.syncHydrateLocalState(CREDENTIALS);
        expect(localHydrateSpy).toHaveBeenCalledWith(CREDENTIALS);

        const remoteRestoreSpy = vi.fn(async () => {});
        let restored = false;
        const restorePromise = syncModule.syncRestore(CREDENTIALS).then(() => {
            restored = true;
        });

        await flushMicrotasks();
        expect(restored).toBe(false);
        expect(remoteRestoreSpy).not.toHaveBeenCalled();

        syncModule.registerSyncRuntime({
            sync: {} as never,
            syncCreate: async () => {},
            syncHydrateLocalState: localHydrateSpy,
            syncRestore: remoteRestoreSpy,
            syncSwitchServer: async () => {},
        });

        await restorePromise;
        expect(restored).toBe(true);
        expect(remoteRestoreSpy).toHaveBeenCalledWith(CREDENTIALS);
        expect(syncModule.isSyncRuntimeLoading()).toBe(false);
    });

    it('propagates parallel syncEngine load failures to pending syncRestore and whenSyncRuntimeReady waiters', async () => {
        vi.resetModules();
        const syncModule = await import('@/sync/sync');
        syncModule.markSyncRuntimeLoading();

        const failure = new Error('syncEngine chunk failed to load');
        const waiter = syncModule.syncRestore(CREDENTIALS);
        syncModule.notifySyncRuntimeLoadFailure(failure);

        await expect(waiter).rejects.toBe(failure);
        await expect(syncModule.whenSyncRuntimeReady()).rejects.toBe(failure);
    });
});
