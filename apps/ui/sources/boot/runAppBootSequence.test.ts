import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';

import { runAppBootSequence, type AppBootReadyState } from './runAppBootSequence';

type Deferred<T> = Readonly<{
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
}>;

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

const CREDENTIALS: AuthCredentials = { token: 'token-1', secret: 'secret-1' };

/** Lets pending microtask chains settle without advancing fake timers. */
async function flushMicrotasks(): Promise<void> {
    for (let index = 0; index < 8; index += 1) {
        await Promise.resolve();
    }
}

describe('runAppBootSequence', () => {
    it('publishes the resolved Account outcome even while unrelated startup storage is pending', async () => {
        const drafts = createDeferred<void>();
        const translations = createDeferred<void>();
        const events: string[] = [];
        const run = runAppBootSequence({
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => null,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: () => drafts.promise,
            prepareTranslations: () => { events.push('translations'); return translations.promise; },
            restoreSync: null,
            onAuthResolved: (signedIn: boolean) => { events.push(signedIn ? 'restored' : 'signed-out'); },
            onReady: () => { events.push('paint'); },
        });
        try {
            await flushMicrotasks();
            expect(events).toEqual(['signed-out', 'translations']);
            drafts.resolve();
            await flushMicrotasks();
            expect(events).toEqual(['signed-out', 'translations']);
        } finally {
            drafts.resolve();
            translations.resolve();
            await run;
        }
        expect(events).toEqual(['signed-out', 'translations', 'paint']);
    });

    it('boots a desktop presenter without entering a held Home credential transaction', async () => {
        const credentials = createDeferred<AuthCredentials | null>();
        const drafts = createDeferred<void>();
        const events: string[] = [];
        const ready: AppBootReadyState[] = [];
        const run = runAppBootSequence({
            context: 'presenter',
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: () => { events.push('credentials'); return credentials.promise; },
            prepareWarmCache: async () => { events.push('account-cache'); },
            prepareSessionDrafts: () => drafts.promise,
            prepareTranslations: async () => { events.push('translations'); },
            restoreSync: async () => { events.push('account-sync'); },
            onReady: state => { ready.push(state); },
        });
        try {
            await flushMicrotasks();
            expect(ready).toEqual([]);
            drafts.resolve();
            await flushMicrotasks();
            expect(ready).toEqual([{ credentials: null }]);
            expect(events).toEqual(['translations']);
        } finally {
            drafts.resolve();
            credentials.resolve(CREDENTIALS);
            await run;
        }
    });

    it('surfaces a rejected crypto runtime while authoritative drafts are still loading', async () => {
        const drafts = createDeferred<void>();
        const failure = new Error('Crypto runtime initialization failed');
        let rejected: unknown;
        const run = runAppBootSequence({
            loadFonts: async () => {},
            sodiumReady: Promise.reject(failure),
            resolveCredentials: async () => null,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: () => drafts.promise,
            prepareTranslations: async () => {},
            restoreSync: null,
            onReady: () => { throw new Error('Unusable runtime painted'); },
        });
        void run.catch(error => { rejected = error; });
        try {
            await flushMicrotasks();
            expect(rejected).toBe(failure);
        } finally {
            drafts.resolve();
            await run.catch(() => {});
        }
    });
    it('rejects crypto initialization failure without painting an unusable route', async () => {
        const failure = new Error('Crypto runtime initialization failed');
        const ready: AppBootReadyState[] = [];
        await expect(runAppBootSequence({
            loadFonts: async () => {},
            sodiumReady: Promise.reject(failure),
            resolveCredentials: async () => null,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            prepareTranslations: async () => {},
            restoreSync: null,
            onReady: state => { ready.push(state); },
        })).rejects.toBe(failure);
        expect(ready).toEqual([]);
    });
    it.each(['app', 'embed'] as const)('waits for the selected locale and English fallback before painting: %s', async (context) => {
        const translations = createDeferred<void>();
        const events: string[] = [];
        const phases: string[] = [];
        const run = runAppBootSequence({
            onPhase: (phase) => { phases.push(phase); },
            context,
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: async () => { events.push('restore-local-settings'); },
            prepareTranslations: async () => { events.push('selected-locale'); await translations.promise; },
            onReady: () => { events.push('paint'); },
        });
        await flushMicrotasks();
        expect(phases.at(-1)).toBe('translations');
        expect(events).toEqual(context === 'embed' ? ['selected-locale'] : ['restore-local-settings', 'selected-locale']);
        translations.resolve();
        await run;
        expect(phases.at(-1)).toBe('ready');
        expect(events.at(-1)).toBe('paint');
    });

    it('leaves translation preparation failures with the boot recovery owner', async () => {
        const failure = new Error('Locale chunk unavailable');
        const ready: AppBootReadyState[] = [];
        await expect(runAppBootSequence({
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => null,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: null,
            prepareTranslations: async () => { throw failure; },
            onReady: (state) => ready.push(state),
        })).rejects.toBe(failure);
        expect(ready).toEqual([]);
    });
    it('boots an embed without opening credential, cache or draft storage or restoring the account', async () => {
        const events: string[] = [];
        const ready: AppBootReadyState[] = [];
        await runAppBootSequence({
            prepareTranslations: async () => {},
            context: 'embed',
            loadFonts: async () => { events.push('fonts'); },
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => { events.push('stored-credentials'); return CREDENTIALS; },
            prepareWarmCache: async () => { events.push('warm-cache'); },
            prepareSessionDrafts: async () => { events.push('draft-storage'); },
            restoreSync: async () => { events.push('account-restore'); },
            onReady: (state) => ready.push(state),
        });
        expect(events).toEqual(['fonts']);
        expect(ready).toEqual([{ credentials: null }]);
    });
    it.each(['authenticated', 'signed-out', 'deferred'] as const)('waits for authoritative drafts before first paint while starting credential-resolved restore without waiting for drafts: %s', async (mode) => {
        const drafts = createDeferred<void>();
        const credentials = createDeferred<AuthCredentials | null>();
        const events: string[] = [];
        const run = runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: () => mode === 'deferred' ? credentials.promise : Promise.resolve(mode === 'authenticated' ? CREDENTIALS : null),
            prepareWarmCache: async () => {},
            prepareSessionDrafts: () => drafts.promise,
            restoreSync: async () => { events.push('restore'); },
            onReady: () => { events.push('ready'); },
        });
        await vi.runAllTimersAsync();
        // Credential-resolved restore starts immediately; deferred credentials never start restore early;
        // first paint always waits for authoritative drafts.
        expect(events).toEqual(mode === 'authenticated' ? ['restore'] : []);
        drafts.resolve();
        await flushMicrotasks();
        if (mode === 'deferred') credentials.resolve(CREDENTIALS);
        await run;
        expect(events).toEqual(mode === 'signed-out' ? ['ready'] : ['restore', 'ready']);
    });

    it('rejects failed authoritative draft preparation without restoring or painting empty state', async () => {
        const failure = new Error('IndexedDB unavailable');
        const events: string[] = [];
        await expect(runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => { throw failure; },
            restoreSync: async () => { events.push('restore'); },
            onReady: () => { events.push('ready'); },
        })).rejects.toBe(failure);
        expect(events).toEqual([]);
    });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'info').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('starts fonts, libsodium and the credential read together instead of chaining them', async () => {
        const fonts = createDeferred<void>();
        const sodium = createDeferred<void>();
        const started: string[] = [];

        const run = runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: () => {
                started.push('fonts');
                return fonts.promise;
            },
            sodiumReady: (() => {
                started.push('sodium');
                return sodium.promise;
            })(),
            resolveCredentials: async () => {
                started.push('credentials');
                return CREDENTIALS;
            },
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: async () => {},
            onReady: () => {},
        });

        // Fonts are still pending. Every other leg already being in flight is what proves the gate
        // costs the maximum of the legs rather than their sum.
        await flushMicrotasks();
        expect([...started].sort()).toEqual(['credentials', 'fonts', 'sodium']);

        fonts.resolve();
        sodium.resolve();
        await vi.runAllTimersAsync();
        await run;
    });

    it('reaches first paint when font loading stalls forever', async () => {
        const fonts = createDeferred<void>();
        const ready: AppBootReadyState[] = [];

        const run = runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: () => fonts.promise,
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: async () => {},
            onReady: (state) => ready.push(state),
        });

        // Optional fonts must not hold first paint behind a deadline. The platform font remains
        // usable while the original load continues in the background.
        await flushMicrotasks();
        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
        await vi.runAllTimersAsync();
        await run;

        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
        expect(console.error).not.toHaveBeenCalled();
    });

    it('waits for a slow keychain read instead of painting signed out and remounting auth', async () => {
        const credentials = createDeferred<AuthCredentials | null>();
        const ready: AppBootReadyState[] = [];
        const restored: AuthCredentials[] = [];

        const run = runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: () => credentials.promise,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: async (value) => {
                restored.push(value);
            },
            onReady: (state) => ready.push(state),
        });

        await vi.advanceTimersByTimeAsync(9_000);
        expect(ready).toEqual([]);
        expect(restored).toEqual([]);
        expect(console.error).not.toHaveBeenCalled();

        // A valid slow read still supplies the sole initial Account authority.
        credentials.resolve(CREDENTIALS);
        await vi.runAllTimersAsync();
        await run;

        expect(restored).toEqual([CREDENTIALS]);
        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
    });

    it('starts restore (its synchronous local phase) before first paint, but never waits for its transport', async () => {
        const events: string[] = [];
        const transport = createDeferred<void>();
        const ready: AppBootReadyState[] = [];

        const run = runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: () => {
                // The warm cache reaches the store here, synchronously, before the carrier.
                events.push('local-restore');
                return transport.promise;
            },
            onReady: (state) => {
                events.push('ready');
                ready.push(state);
            },
        });

        // An unreachable Home's carrier never settles: the cached rows must still paint.
        await vi.runAllTimersAsync();
        await run;
        expect(events).toEqual(['local-restore', 'ready']);
        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
        transport.resolve();
    });

    it('keeps a transport restore that rejects after first paint from escaping as an unhandled rejection', async () => {
        const transport = createDeferred<void>();
        const ready: AppBootReadyState[] = [];

        await runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: () => transport.promise,
            onReady: (state) => ready.push(state),
        });

        transport.reject(new Error('carrier unreachable'));
        await flushMicrotasks();
        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
        // A handled failure that startup continues past is a developer diagnostic, not a person's error: Expo turns
        // console.error into a raw on-screen toast, which drew under the phone tab bar (LABPARITY-ACCEPT-D-1118).
        expect(console.error).not.toHaveBeenCalled();
        expect(console.info).toHaveBeenCalledWith(
            'Failed to restore sync during init, continuing startup:',
            expect.any(Error),
        );
    });

    it('boots with fallback fonts when font loading rejects', async () => {
        const ready: AppBootReadyState[] = [];

        await runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {
                throw new Error('font registry unavailable');
            },
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: async () => {},
            onReady: (state) => ready.push(state),
        });

        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
    });

    it('restores cold without waiting for optional cache preparation or restoring again when it lands', async () => {
        const key = createDeferred<void>();
        const ready: AppBootReadyState[] = [];
        const restored: AuthCredentials[] = [];
        const run = runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: () => key.promise,
            prepareSessionDrafts: async () => {},
            restoreSync: async (credentials) => { restored.push(credentials); },
            onReady: (state) => ready.push(state),
        });
        try {
            await flushMicrotasks();
            expect(ready).toEqual([{ credentials: CREDENTIALS }]);
            expect(restored).toEqual([CREDENTIALS]);
        } finally {
            key.resolve();
            await run;
        }
        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
        expect(restored).toEqual([CREDENTIALS]);
        expect(console.error).not.toHaveBeenCalled();
    });

    it('hydrates a native returning account after its warm-cache key is available', async () => {
        const key = createDeferred<void>();
        const warmReads: string[] = [];
        const ready: AppBootReadyState[] = [];
        let cachedLayout: string | null = null;
        const run = runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            waitForWarmCache: true,
            prepareWarmCache: async () => {
                await key.promise;
                cachedLayout = 'retained layout';
            },
            prepareSessionDrafts: async () => {},
            restoreSync: async () => { warmReads.push(cachedLayout ?? 'miss'); },
            onReady: state => ready.push(state),
        });
        await flushMicrotasks();
        const readsBeforeKey = warmReads.slice();
        key.resolve();
        await run;

        expect(readsBeforeKey).toEqual([]);
        expect(warmReads).toEqual(['retained layout']);
        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
    });

    it('boots when sync restore rejects', async () => {
        const ready: AppBootReadyState[] = [];

        await runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: async () => {
                throw new Error('restore failed');
            },
            onReady: (state) => ready.push(state),
        });

        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
    });

    it('does not re-key the auth tree when a deferred read confirms there is no session', async () => {
        const credentials = createDeferred<AuthCredentials | null>();
        const ready: AppBootReadyState[] = [];
        const restoreSync = vi.fn(async () => {});

        const run = runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: () => credentials.promise,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync,
            onReady: (state) => ready.push(state),
        });

        await vi.runAllTimersAsync();
        expect(ready).toEqual([]);
        expect(restoreSync).not.toHaveBeenCalled();
        credentials.resolve(null);
        await vi.runAllTimersAsync();
        await run;

        expect(ready).toEqual([{ credentials: null }]);
        expect(restoreSync).not.toHaveBeenCalled();
    });

    it('skips sync restore when the host has no restore owner (desktop activity overlay)', async () => {
        const ready: AppBootReadyState[] = [];

        await runAppBootSequence({
            prepareTranslations: async () => {},
            loadFonts: async () => {},
            sodiumReady: Promise.resolve(),
            resolveCredentials: async () => CREDENTIALS,
            prepareWarmCache: async () => {},
            prepareSessionDrafts: async () => {},
            restoreSync: null,
            onReady: (state) => ready.push(state),
        });

        expect(ready).toEqual([{ credentials: CREDENTIALS }]);
    });
});

it('publishes an authenticated demo display after drafts and translations without resolving credentials', async () => {
    const events: string[] = [];
    const onReady = vi.fn();
    await runAppBootSequence({
        context: 'demo',
        loadFonts: async () => {},
        sodiumReady: Promise.resolve(),
        resolveCredentials: async () => { events.push('credentials'); return CREDENTIALS; },
        prepareWarmCache: async () => { events.push('cache'); },
        prepareSessionDrafts: async () => { events.push('drafts'); },
        prepareTranslations: async () => { events.push('translations'); },
        restoreSync: async () => { events.push('restore'); },
        onReady,
    });
    expect(events).toEqual(['drafts', 'translations']);
    expect(onReady).toHaveBeenCalledWith({ credentials: null, authenticatedDisplay: true });
});
