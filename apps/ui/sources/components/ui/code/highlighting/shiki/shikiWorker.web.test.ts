import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { LanguageRegistration } from 'shiki';

import type { ShikiWorkerRequest, ShikiWorkerResponse } from './shikiWorkerProtocol';

const grammarLoaderSpy = vi.fn(async (lang: 'typescript' | 'javascript' | 'vue'): Promise<readonly LanguageRegistration[]> => {
    if (lang === 'typescript') {
        const mod = await import('@shikijs/langs/typescript');
        return (mod.default ?? mod) as readonly LanguageRegistration[];
    }
    if (lang === 'javascript') {
        const mod = await import('@shikijs/langs/javascript');
        return (mod.default ?? mod) as readonly LanguageRegistration[];
    }
    const mod = await import('@shikijs/langs/vue');
    return (mod.default ?? mod) as readonly LanguageRegistration[];
});

vi.mock('./loadShikiLanguages', () => ({
    loadShikiLanguages: async () => ({
        typescript: async () => ({ default: await grammarLoaderSpy('typescript') }),
        ts: async () => ({ default: await grammarLoaderSpy('typescript') }),
        javascript: async () => ({ default: await grammarLoaderSpy('javascript') }),
        vue: async () => ({ default: await grammarLoaderSpy('vue') }),
        text: async () => ({ default: [] }),
    }),
}));

type WorkerHandle = {
    url: string;
    requests: ShikiWorkerRequest[];
    terminated: boolean;
    onerror: ((event: { message?: string; error?: unknown }) => void) | null;
    onmessage: ((event: { data: ShikiWorkerResponse }) => void) | null;
    triggerError: (message: string) => void;
    reply: (response: ShikiWorkerResponse) => void;
};

function installMockWorkerBoundary(options?: Readonly<{
    autoRespondWithRealRuntime?: boolean;
    throwOnConstruct?: Error;
    holdRequests?: boolean;
}>) {
    const handles: WorkerHandle[] = [];
    const pendingDeliveries: Array<() => void> = [];

    class MockBrowserWorker {
        url: string;
        requests: ShikiWorkerRequest[] = [];
        terminated = false;
        onerror: ((event: { message?: string; error?: unknown }) => void) | null = null;
        onmessage: ((event: { data: ShikiWorkerResponse }) => void) | null = null;
        private runtimePort: {
            onmessage: ((event: { data: ShikiWorkerRequest }) => void) | null;
            postMessage: (message: ShikiWorkerResponse) => void;
        } | null = null;

        constructor(url: string) {
            if (options?.throwOnConstruct) throw options.throwOnConstruct;
            this.url = url;
            handles.push(this);
            if (options?.autoRespondWithRealRuntime) {
                const port = {
                    onmessage: null as ((event: { data: ShikiWorkerRequest }) => void) | null,
                    postMessage: (message: ShikiWorkerResponse) => {
                        if (this.terminated) return;
                        const deliver = () => {
                            if (!this.terminated) this.onmessage?.({ data: structuredClone(message) });
                        };
                        if (options.holdRequests) {
                            pendingDeliveries.push(deliver);
                        } else {
                            queueMicrotask(deliver);
                        }
                    },
                };
                this.runtimePort = port;
                void import('./shikiWorkerRuntime').then(({ installShikiWorker }) => {
                    installShikiWorker(port);
                    for (const queued of this.requests) {
                        port.onmessage?.({ data: structuredClone(queued) });
                    }
                });
            }
        }

        postMessage(message: ShikiWorkerRequest) {
            if (this.terminated) return;
            this.requests.push(message);
            if (this.runtimePort?.onmessage) {
                this.runtimePort.onmessage({ data: structuredClone(message) });
            }
        }

        terminate() {
            this.terminated = true;
        }

        triggerError(message: string) {
            this.onerror?.({ message });
        }

        reply(response: ShikiWorkerResponse) {
            if (this.terminated) return;
            this.onmessage?.({ data: response });
        }
    }

    vi.stubGlobal('Worker', MockBrowserWorker);
    return {
        handles,
        flushHeldDeliveries() {
            while (pendingDeliveries.length > 0) {
                pendingDeliveries.shift()?.();
            }
        },
    };
}

function makeColors(keyword = '#123456') {
    return {
        surface: { base: '#ffffff', inset: '#f6f8fa' },
        text: { primary: '#24292f', secondary: '#57606a' },
        syntax: {
            default: '#24292f',
            keyword,
            string: '#0a3069',
            comment: '#6e7781',
            number: '#0550ae',
            function: '#8250df',
        },
    };
}

async function importFreshWebTokenizer() {
    vi.resetModules();
    const [owner, logMod] = await Promise.all([
        import('./shikiTokenize.web'),
        import('@/log'),
    ]);
    logMod.log.clear();
    return { owner, log: logMod.log };
}

describe('web Shiki worker_wasm off-main-thread highlighting', () => {
    beforeEach(() => {
        grammarLoaderSpy.mockClear();
        vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it.each(['', '/app'])('highlights and caches blocks in the real Oniguruma runtime from export base %j', async (basePath) => {
        vi.stubEnv('EXPO_BASE_URL', basePath);
        vi.stubGlobal('location', { origin: 'https://app.example' });
        const { handles } = installMockWorkerBoundary({ autoRespondWithRealRuntime: true });
        const { owner } = await importFreshWebTokenizer();
        const release = owner.retainShikiWorker();
        const colors = makeColors('#123456');
        const lines = ['const answer = 42;', '// hello world'];

        try {
            // Uncached sync read returns null (never blocks main thread).
            expect(owner.readShikiTokenizedLines({ isDark: false, language: 'typescript', lines, colors })).toBeNull();

            // 6 concurrent callers for the same block collapse to 1 worker request.
            const results = await Promise.all(
                Array.from({ length: 6 }, () => owner.shikiTokenizeLines({ isDark: false, language: 'typescript', lines, colors })),
            );

            expect(handles).toHaveLength(1);
            expect(handles[0]!.url).toBe(`https://app.example${basePath}/happier-shiki-worker.js`);
            expect(handles[0]!.requests.filter((r) => r.type === 'tokenizeLines')).toHaveLength(1);
            expect(results[0]!.tokensByLine.map((row) => row.map((t) => t.text).join(''))).toEqual(lines);
            expect(results[0]!.tokensByLine[0]?.find((t) => t.text === 'const')?.color).toBe('#123456');
            for (const result of results) {
                expect(result).toBe(results[0]);
            }

            // Subsequent sync and async reads hit LRU cache with 0 additional worker requests and identical references.
            const cachedSync = owner.readShikiTokenizedLines({ isDark: false, language: 'typescript', lines, colors });
            const cachedAsync = await owner.shikiTokenizeLines({ isDark: false, language: 'typescript', lines, colors });
            expect(cachedSync).toBe(results[0]);
            expect(cachedAsync).toBe(results[0]);
            expect(handles[0]!.requests.filter((r) => r.type === 'tokenizeLines')).toHaveLength(1);

            // Scope tokenization also runs through the same worker without touching main-thread Shiki.
            const scopes = await owner.shikiTokenizeScopeLines({
                isDark: false,
                language: 'typescript',
                lines: ['export class Box {', '    read(): void {}', '}'],
            });
            expect(scopes[0]?.find((t) => t.text === 'Box')).toMatchObject({
                column: 13,
                scopes: expect.arrayContaining(['entity.name.type.class.ts']),
            });
        } finally {
            release();
        }
    });

    it('deterministically terminates the worker via microtask when active consumers and pending requests reach 0 (zero TTL timers)', async () => {
        const { handles } = installMockWorkerBoundary();
        const { owner } = await importFreshWebTokenizer();
        const colors = makeColors();

        const releaseA = owner.retainShikiWorker();
        const releaseB = owner.retainShikiWorker();

        const firstPromise = owner.shikiTokenizeLines({ isDark: false, language: 'typescript', lines: ['const a = 1;'], colors });
        await vi.waitFor(() => expect(handles[0]?.requests.length).toBe(1));
        expect(handles[0]!.terminated).toBe(false);

        // Releasing one consumer keeps the worker alive.
        releaseA();
        await Promise.resolve();
        expect(handles[0]!.terminated).toBe(false);

        // Releasing the last consumer while a request is still in flight keeps the worker alive until it settles.
        releaseB();
        await Promise.resolve();
        expect(handles[0]!.terminated).toBe(false);

        const req = handles[0]!.requests[0]!;
        handles[0]!.reply({
            id: req.id,
            ok: true,
            type: 'tokenizeLines',
            fg: '#111',
            tokensByLine: [[{ text: 'const a = 1;', color: '#123456' }]],
        });
        await firstPromise;

        // Deterministic microtask teardown with zero timers!
        await Promise.resolve();
        await Promise.resolve();
        expect(handles[0]!.terminated).toBe(true);

        // New demand cleanly spawns a fresh worker.
        const releaseC = owner.retainShikiWorker();
        const secondPromise = owner.shikiTokenizeLines({ isDark: false, language: 'typescript', lines: ['const b = 2;'], colors });
        await vi.waitFor(() => expect(handles).toHaveLength(2));
        await vi.waitFor(() => expect(handles[1]?.requests.length).toBe(1));
        expect(handles[1]!.terminated).toBe(false);
        const req2 = handles[1]!.requests[0]!;
        handles[1]!.reply({
            id: req2.id,
            ok: true,
            type: 'tokenizeLines',
            fg: '#111',
            tokensByLine: [[{ text: 'const b = 2;', color: '#123456' }]],
        });
        await secondPromise;
        releaseC();
        await Promise.resolve();
        await Promise.resolve();
        expect(handles[1]!.terminated).toBe(true);
    });

    it('reports Worker unavailability on the default-on diagnostic signal and never falls back to main-thread WASM', async () => {
        vi.stubGlobal('Worker', undefined);
        const { owner, log } = await importFreshWebTokenizer();
        owner.resetShikiWorkerDiagnosticsForTests();

        await expect(
            owner.shikiTokenizeLines({ isDark: false, language: 'typescript', lines: ['const x = 1;'], colors: makeColors() }),
        ).rejects.toMatchObject({ code: 'worker_unavailable' });

        const diag = owner.readShikiWorkerDiagnostics();
        expect(diag.totalFailures).toBe(1);
        expect(diag.countsByReason.worker_unavailable).toBe(1);
        expect(diag.lastReason).toBe('worker_unavailable');
        expect(log.getLogs().some((entry) => entry.includes('shiki web worker degraded to plain text') && entry.includes('worker_unavailable'))).toBe(true);
    });

    it('reports worker construction failures and runtime worker crashes visibly, settles waiters, and allows clean recovery', async () => {
        installMockWorkerBoundary({ throwOnConstruct: new Error('CSP blocked worker') });
        const { owner, log } = await importFreshWebTokenizer();
        owner.resetShikiWorkerDiagnosticsForTests();

        await expect(
            owner.shikiTokenizeLines({ isDark: false, language: 'typescript', lines: ['const a = 1;'], colors: makeColors() }),
        ).rejects.toMatchObject({ code: 'worker_construct_failed' });

        expect(owner.readShikiWorkerDiagnostics()).toMatchObject({
            totalFailures: 1,
            lastReason: 'worker_construct_failed',
            countsByReason: expect.objectContaining({ worker_construct_failed: 1 }),
        });

        // Now install a working worker boundary that crashes on the first request, then recovers on the second.
        const { handles } = installMockWorkerBoundary();
        const release = owner.retainShikiWorker();
        try {
            const crashed = owner.shikiTokenizeLines({ isDark: false, language: 'typescript', lines: ['const b = 2;'], colors: makeColors() });
            await vi.waitFor(() => expect(handles[0]?.requests.length).toBe(1));
            handles[0]!.triggerError('WASM OOM');

            await expect(crashed).rejects.toMatchObject({ code: 'worker_error' });
            expect(handles[0]!.terminated).toBe(true);
            expect(owner.readShikiWorkerDiagnostics()).toMatchObject({
                totalFailures: 2,
                lastReason: 'worker_error',
                countsByReason: expect.objectContaining({ worker_error: 1 }),
            });
            expect(log.getLogs().some((entry) => entry.includes('worker_error') && entry.includes('WASM OOM'))).toBe(true);

            // Subsequent request boots a fresh worker cleanly.
            const recovered = owner.shikiTokenizeLines({ isDark: false, language: 'typescript', lines: ['const c = 3;'], colors: makeColors() });
            await vi.waitFor(() => expect(handles).toHaveLength(2));
            await vi.waitFor(() => expect(handles[1]?.requests.length).toBe(1));
            handles[1]!.reply({
                id: handles[1]!.requests[0]!.id,
                ok: true,
                type: 'tokenizeLines',
                fg: '#111',
                tokensByLine: [[{ text: 'const c = 3;', color: '#123456' }]],
            });
            await expect(recovered).resolves.toMatchObject({ fg: '#111' });
        } finally {
            release();
        }
    });

    it('keeps shiki/core, Oniguruma WASM, JS regex engine, and grammar JS completely out of the main-thread web bundle', async () => {
        const result = await build({
            entryPoints: [resolve(process.cwd(), 'sources/components/ui/code/highlighting/shiki/shikiTokenize.web.ts')],
            bundle: true,
            format: 'cjs',
            platform: 'browser',
            // Workspace packages are read from source: a test computer has no built copy of them.
            conditions: ['happier-source'],
            write: false,
            metafile: true,
            resolveExtensions: ['.web.ts', '.web.tsx', '.ts', '.tsx', '.mjs', '.js', '.json'],
            external: ['react-native', 'expo-asset', 'expo-file-system'],
            plugins: [{
                name: 'stub-generated-grammars',
                setup(plugin) {
                    plugin.onResolve({ filter: /generatedShikiGrammarAssets$/ }, () => ({
                        path: 'generatedShikiGrammarAssets',
                        namespace: 'stub',
                    }));
                    plugin.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
                        contents: 'export const SHIKI_LANGUAGE_ASSETS = {};',
                        loader: 'js',
                    }));
                },
            }],
        });

        const inputs = Object.keys(result.metafile!.inputs);
        const forbidden = inputs.filter((file) =>
            /@shikijs\/(?:core|engine-oniguruma|engine-javascript|langs|themes)|shiki\/wasm|onig\.wasm/i.test(file),
        );
        expect(forbidden, 'main-thread web tokenizer must never bundle Shiki runtime or WASM').toEqual([]);
    });
});
