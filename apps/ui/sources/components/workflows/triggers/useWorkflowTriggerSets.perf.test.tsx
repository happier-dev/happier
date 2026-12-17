import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { StorageState } from '@/sync/store/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    listWorkflowTriggerPage: vi.fn(),
    settledFocusedRead: false,
    activeLifetime: null as ServerAccountScopeLifetime | null,
    homeAccountChangeListeners: new Set<(event: {
        serverId: string;
        source?: 'connected' | 'catch-up-pending' | 'socket' | 'snapshot';
        changesCatchUp?: true;
        changeKinds?: readonly string[];
        workflowTriggersAffect?: boolean;
    }) => void>(),
}));

vi.mock('@/sync/domains/workflows/workflowTriggerActions', () => ({
    listWorkflowTriggerPage: (...args: unknown[]) => mocks.listWorkflowTriggerPage(...args),
}));

vi.mock('@/sync/runtime/orchestration/homeAccountChange', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/runtime/orchestration/homeAccountChange')>()),
    subscribeHomeAccountChange: (listener: (event: { serverId: string; workflowTriggersAffect?: boolean }) => void) => {
        mocks.homeAccountChangeListeners.add(listener);
        return () => { mocks.homeAccountChangeListeners.delete(listener); };
    },
}));

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>()),
    areServerProfileIdentifiersEquivalent: (a: string, b: string) => a === b,
}));

vi.mock('@/components/navigation/connectionStatus/HomeReachabilityGate', () => ({
    useActiveHomeSettling: () => false,
}));

vi.mock('@/sync/domains/state/storageStore', async () => {
    const { create } = await import('zustand');
    const store = create(() => ({
        automations: {},
        workflowTriggerSetIdsByQuery: {},
        workflowTriggerSetsById: {},
        workflowTriggerChanges: { version: 0, byQuery: {}, managedRestatements: {} },
        focusedTriggerRevision: 1,
        selectFocusedAccountTriggerRevision: (state: { focusedTriggerRevision: number }) => state.focusedTriggerRevision,
        hasSettledFocusedAccountTriggerRead: () => mocks.settledFocusedRead,
    }));
    return { storage: store, getStorage: () => store, useStorage: store };
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { getStorage, useStorage } = await import('@/sync/domains/state/storageStore');
    return {
        getStorage,
        useStorage,
        useActiveServerAccountScopeLifetime: () => mocks.activeLifetime,
    };
});

const { getStorage } = await import('@/sync/domains/state/storageStore');
const { useWorkflowTriggerSets } = await import('./useWorkflowTriggerSets');

function createLifetime(serverId: string, accountId: string): ServerAccountScopeLifetime & Readonly<{ retire(): void }> {
    const retireListeners = new Set<() => void>();
    let current = true;
    return {
        scope: { serverId, accountId, scopeKey: `${serverId}:${accountId}` } as ServerAccountScopeLifetime['scope'],
        isCurrent: () => current,
        onRetire: (listener: () => void) => {
            retireListeners.add(listener);
            return { dispose: () => { retireListeners.delete(listener); } };
        },
        retire: () => {
            current = false;
            for (const listener of retireListeners) listener();
            retireListeners.clear();
        },
    };
}

/** The mocked store's own revision field, read by its `selectFocusedAccountTriggerRevision`; the real state has no such key. */
function setFocusedTriggerRevision(focusedTriggerRevision: number): void {
    getStorage().setState({ focusedTriggerRevision } as Partial<StorageState>);
}

describe('useWorkflowTriggerSets perf contracts (W2-10)', () => {
    afterEach(() => {
        standardCleanup();
        mocks.listWorkflowTriggerPage.mockReset();
        mocks.settledFocusedRead = false;
        mocks.homeAccountChangeListeners.clear();
    });

    it('retains focused account_all settlement even when explicit accountLifetime equals the focused Account', async () => {
        const lifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = lifetime;
        mocks.settledFocusedRead = true;

        const hook = await renderHook(
            ({ demanded }: { demanded: boolean }) => useWorkflowTriggerSets({ scope: 'account_all' }, lifetime, { demanded }),
            { initialProps: { demanded: true } },
        );
        await flushHookEffects({ cycles: 3 });

        expect(hook.getCurrent().status).toBe('ready');
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(0);

        // Hide and re-show: still 0 redundant account_all reads
        await hook.rerender({ demanded: false });
        await flushHookEffects({ cycles: 2 });
        await hook.rerender({ demanded: true });
        await flushHookEffects({ cycles: 3 });

        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(0);
        await hook.unmount();
    });

    it('coalesces K co-mounted subject reads into 1 in-flight request and reuses warm attachedPage on remount', async () => {
        const lifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = lifetime;
        let resolveFetch!: (value: unknown) => void;
        mocks.listWorkflowTriggerPage.mockImplementation(() => new Promise(resolve => { resolveFetch = resolve; }));

        const subject = { kind: 'session' as const, serverId: 'home-1', sessionId: 'sess-1' };
        const hook = await renderHook(() => {
            const first = useWorkflowTriggerSets({ subject }, lifetime);
            const second = useWorkflowTriggerSets({ subject }, lifetime);
            const third = useWorkflowTriggerSets({ subject }, lifetime);
            return { first, second, third };
        });
        await flushHookEffects({ cycles: 2 });

        // All 3 co-mounted surfaces share 1 in-flight HTTP request
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        resolveFetch({ sets: [], attached: [], nextCursor: null, skippedNotSharedCount: 2 });
        await flushHookEffects({ cycles: 4 });

        expect(hook.getCurrent().first.status).toBe('ready');
        expect(hook.getCurrent().second.attachedPage?.skippedNotSharedCount).toBe(2);
        expect(hook.getCurrent().third.attachedPage?.skippedNotSharedCount).toBe(2);
        await hook.unmount();

        // Mounting a 4th surface while lifetime is warm reuses shared attachedPage with 0 HTTP calls
        const fourth = await renderHook(() => useWorkflowTriggerSets({ subject }, lifetime));
        await flushHookEffects({ cycles: 3 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        expect(fourth.getCurrent().attachedPage?.skippedNotSharedCount).toBe(2);
        await fourth.unmount();
    });

    it('invalidates cached attachedPage when an Account change arrives while unmounted and revalidates on remount', async () => {
        const lifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = lifetime;
        mocks.listWorkflowTriggerPage
            .mockResolvedValueOnce({ sets: [], attached: [], nextCursor: null, skippedNotSharedCount: 2 })
            .mockResolvedValueOnce({ sets: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 });

        const subject = { kind: 'session' as const, serverId: 'home-1', sessionId: 'sess-unmounted-change' };
        const first = await renderHook(() => useWorkflowTriggerSets({ subject }, lifetime));
        await flushHookEffects({ cycles: 4 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        expect(first.getCurrent().attachedPage?.skippedNotSharedCount).toBe(2);
        await first.unmount();

        // While no consumer is mounted, an Account change/revocation arrives for this Home.
        for (const listener of [...mocks.homeAccountChangeListeners]) {
            listener({ serverId: 'home-1', workflowTriggersAffect: true });
        }

        // Remounting must revalidate instead of serving the stale cached attachedPage.
        const second = await renderHook(() => useWorkflowTriggerSets({ subject }, lifetime));
        await flushHookEffects({ cycles: 4 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(2);
        expect(second.getCurrent().attachedPage?.skippedNotSharedCount).toBe(0);
        await second.unmount();

        // Retiring the lifetime releases the lifetime-level Account change subscription.
        lifetime.retire();
        expect(mocks.homeAccountChangeListeners.size).toBe(0);
    });

    it('coalesces concurrent account_all mounts into 1 in-flight read instead of 2 (W7-01)', async () => {
        const lifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = lifetime;
        mocks.settledFocusedRead = false;
        let resolveFetch!: (value: unknown) => void;
        mocks.listWorkflowTriggerPage.mockImplementation(() => new Promise(resolve => { resolveFetch = resolve; }));

        const hook = await renderHook(() => {
            const column = useWorkflowTriggerSets({ scope: 'account_all' }, undefined, { demanded: true });
            const libraryHome = useWorkflowTriggerSets({ scope: 'account_all' }, undefined, { demanded: true });
            return { column, libraryHome };
        });
        await flushHookEffects({ cycles: 2 });

        // Both co-mounted desktop surfaces share ONE in-flight account_all walk.
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        resolveFetch({ sets: [] });
        await flushHookEffects({ cycles: 4 });

        expect(hook.getCurrent().column.status).toBe('ready');
        expect(hook.getCurrent().libraryHome.status).toBe('ready');
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        await hook.unmount();
    });

    it('shares in-flight account_all walk even after an account wake marks shared entries stale (W8-FIN-02)', async () => {
        const lifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = lifetime;
        mocks.settledFocusedRead = false;
        let resolveFetch!: (value: unknown) => void;
        mocks.listWorkflowTriggerPage.mockImplementation(() => new Promise(resolve => { resolveFetch = resolve; }));

        const first = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, undefined, { demanded: true }));
        await flushHookEffects({ cycles: 2 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        // An account wake arrives while Walk 1 is still in flight, then a second caller mounts.
        for (const listener of [...mocks.homeAccountChangeListeners]) {
            listener({ serverId: 'home-1', workflowTriggersAffect: true });
        }
        const second = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, lifetime, { demanded: true }));
        await flushHookEffects({ cycles: 2 });

        // Must join the in-flight account_all walk rather than spawning a concurrent duplicate walk.
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        resolveFetch({ sets: [] });
        await flushHookEffects({ cycles: 4 });
        expect(first.getCurrent().status).toBe('ready');
        expect(second.getCurrent().status).toBe('ready');
        await first.unmount();
        await second.unmount();
    });

    it('shares in-flight account_all walk across distinct ServerAccountScopeLifetime wrappers for the same Account scope (W8-FIN-02)', async () => {
        const activeLifetime = createLifetime('home-1', 'acc-1');
        const addressedBinding = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = activeLifetime;
        mocks.settledFocusedRead = false;
        let resolveFetch!: (value: unknown) => void;
        mocks.listWorkflowTriggerPage.mockImplementation(() => new Promise(resolve => { resolveFetch = resolve; }));

        const first = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, undefined, { demanded: true }));
        await flushHookEffects({ cycles: 2 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        // Second caller uses a separate ServerAccountScopeLifetime wrapper (e.g. useServerCredentialAccountScopeBinding)
        // for the exact same Account scope while Walk 1 is still in flight.
        const second = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, addressedBinding, { demanded: true }));
        await flushHookEffects({ cycles: 2 });

        // Must join the existing in-flight walk rather than launching a second concurrent 4-page walk.
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        resolveFetch({ sets: [] });
        await flushHookEffects({ cycles: 4 });
        expect(first.getCurrent().status).toBe('ready');
        expect(second.getCurrent().status).toBe('ready');
        await first.unmount();
        await second.unmount();

        // Retiring both lifetimes cleans up the scope-level Account change subscription.
        activeLifetime.retire();
        addressedBinding.retire();
        expect(mocks.homeAccountChangeListeners.size).toBe(0);
    });

    it('keeps a shared account_all walk alive for a second binding when the creator binding unmounts and retires mid-walk (W8-FIN-02)', async () => {
        const activeLifetime = createLifetime('home-1', 'acc-1');
        const creatorBinding = createLifetime('home-1', 'acc-1');
        const joinerBinding = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = activeLifetime;
        mocks.settledFocusedRead = false;
        let resolveFetch!: (value: unknown) => void;
        let capturedSignal: AbortSignal | undefined;
        mocks.listWorkflowTriggerPage.mockImplementation((_req: unknown, opts?: { signal?: AbortSignal }) => {
            capturedSignal = opts?.signal;
            return new Promise((resolve, reject) => {
                opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                resolveFetch = resolve;
            });
        });

        const creator = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, creatorBinding, { demanded: true }));
        await flushHookEffects({ cycles: 2 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        const joiner = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, joinerBinding, { demanded: true }));
        await flushHookEffects({ cycles: 2 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        // Creator unmounts and its component-local binding retires mid-walk.
        await creator.unmount();
        creatorBinding.retire();
        await flushHookEffects({ cycles: 2 });

        // The shared in-flight walk must remain alive for the still-mounted joiner.
        expect(capturedSignal?.aborted).toBe(false);
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        resolveFetch({ sets: [] });
        await flushHookEffects({ cycles: 4 });
        expect(joiner.getCurrent().status).toBe('ready');
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        await joiner.unmount();
        activeLifetime.retire();
        joinerBinding.retire();
        expect(mocks.homeAccountChangeListeners.size).toBe(0);
    });

    it('keeps a single in-flight walk alive without aborting when a single subscriber effect re-runs synchronously (W8-FIN-02)', async () => {
        const activeLifetime = createLifetime('home-1', 'acc-1');
        const firstBinding = createLifetime('home-1', 'acc-1');
        const secondBinding = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = activeLifetime;
        mocks.settledFocusedRead = false;
        let resolveFetch!: (value: unknown) => void;
        let firstSignal: AbortSignal | undefined;
        mocks.listWorkflowTriggerPage.mockImplementation((_req: unknown, opts?: { signal?: AbortSignal }) => {
            firstSignal ??= opts?.signal;
            return new Promise((resolve, reject) => {
                opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                resolveFetch = resolve;
            });
        });

        const hook = await renderHook(
            ({ binding }: { binding: ServerAccountScopeLifetime }) =>
                useWorkflowTriggerSets({ scope: 'account_all' }, binding, { demanded: true }),
            { initialProps: { binding: firstBinding } },
        );
        await flushHookEffects({ cycles: 2 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        expect(firstSignal?.aborted).toBe(false);

        // Effect re-runs for the sole subscriber (1 -> 0 -> 1 in the same commit):
        // must re-join the existing walk on the deferred release without aborting or restarting.
        await hook.rerender({ binding: secondBinding });
        await flushHookEffects({ cycles: 2 });
        expect(firstSignal?.aborted).toBe(false);
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        resolveFetch({ sets: [] });
        await flushHookEffects({ cycles: 4 });
        expect(hook.getCurrent().status).toBe('ready');
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        await hook.unmount();
        activeLifetime.retire();
        firstBinding.retire();
        secondBinding.retire();
    });

    it('still aborts an in-flight walk on the deferred tick when the last subscriber genuinely unmounts (W8-FIN-02)', async () => {
        const activeLifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = activeLifetime;
        mocks.settledFocusedRead = false;
        let capturedSignal: AbortSignal | undefined;
        mocks.listWorkflowTriggerPage.mockImplementation((_req: unknown, opts?: { signal?: AbortSignal }) => {
            capturedSignal = opts?.signal;
            return new Promise((_resolve, reject) => {
                opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
            });
        });

        const hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, undefined, { demanded: true }));
        await flushHookEffects({ cycles: 2 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        expect(capturedSignal?.aborted).toBe(false);

        await hook.unmount();
        await flushHookEffects({ cycles: 2 });
        expect(capturedSignal?.aborted).toBe(true);

        activeLifetime.retire();
    });

    it('does not join a pre-invalidation in-flight walk when a trigger invalidation arrives mid-walk (SEC63 M1)', async () => {
        const activeLifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = activeLifetime;
        mocks.settledFocusedRead = false;
        setFocusedTriggerRevision(1);

        let firstSignal: AbortSignal | undefined;
        let resolveFirst!: (value: unknown) => void;
        let resolveSecond!: (value: unknown) => void;
        let callIndex = 0;
        mocks.listWorkflowTriggerPage.mockImplementation((_req: unknown, opts?: { signal?: AbortSignal }) => {
            callIndex += 1;
            const currentCall = callIndex;
            if (currentCall === 1) {
                firstSignal = opts?.signal;
                return new Promise((resolve, reject) => {
                    opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                    resolveFirst = resolve;
                });
            }
            return new Promise((resolve, reject) => {
                opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                resolveSecond = resolve;
            });
        });

        const hook = await renderHook(() => useWorkflowTriggerSets({ scope: 'account_all' }, undefined, { demanded: true }));
        await flushHookEffects({ cycles: 2 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        expect(firstSignal?.aborted).toBe(false);

        // An invalidation arrives while Walk 1 is still in flight.
        await React.act(async () => {
            setFocusedTriggerRevision(2);
        });
        await flushHookEffects({ cycles: 2 });

        // Must NOT join the pre-invalidation walk; must start Walk 2 and abort Walk 1 on the deferred tick.
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(2);
        expect(firstSignal?.aborted).toBe(true);

        resolveFirst({ sets: [] });
        resolveSecond({ sets: [] });
        await flushHookEffects({ cycles: 4 });
        expect(hook.getCurrent().status).toBe('ready');

        await hook.unmount();
        setFocusedTriggerRevision(1);
        activeLifetime.retire();
    });

    it('does not mark warm attachedPage stale when producer marks workflowTriggersAffect false (W8-FIN-02)', async () => {
        const lifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = lifetime;
        mocks.listWorkflowTriggerPage.mockResolvedValue({ sets: [], attached: [], nextCursor: null, skippedNotSharedCount: 1 });

        const subject = { kind: 'session' as const, serverId: 'home-1', sessionId: 'sess-classified-wake' };
        const first = await renderHook(() => useWorkflowTriggerSets({ subject }, lifetime));
        await flushHookEffects({ cycles: 4 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        await first.unmount();

        // Producer-decided workflowTriggersAffect: false (e.g. pre-feed Artifact push or non-trigger kinds) must not stale.
        for (const listener of [...mocks.homeAccountChangeListeners]) {
            listener({ serverId: 'home-1', source: 'socket', changesCatchUp: true, changeKinds: ['artifact'], workflowTriggersAffect: false });
            listener({ serverId: 'home-1', changeKinds: ['session'], workflowTriggersAffect: false });
            listener({ serverId: 'home-1', changeKinds: ['machine'], workflowTriggersAffect: false });
        }

        const second = await renderHook(() => useWorkflowTriggerSets({ subject }, lifetime));
        await flushHookEffects({ cycles: 4 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        await second.unmount();
        lifetime.retire();
    });

    it('reuses settled scopeSessionId read across demanded flicker and remount while idle, and refreshes on workflowTriggersAffect true (W8-FIN-02 W19)', async () => {
        const lifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = lifetime;
        mocks.listWorkflowTriggerPage.mockResolvedValue({
            sets: [],
            pullRequestLinks: { status: 'ready', links: [] },
        });

        const hook = await renderHook(
            ({ demanded }: { demanded: boolean }) => useWorkflowTriggerSets({ lifetimeSession: { sessionId: 'sess-warm-1' } }, lifetime, { demanded }),
            { initialProps: { demanded: true } },
        );
        await flushHookEffects({ cycles: 4 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent().status).toBe('ready');

        // Non-trigger wakes + demanded toggle false -> true while idle must issue 0 extra reads.
        await React.act(async () => {
            for (const listener of [...mocks.homeAccountChangeListeners]) {
                listener({ serverId: 'home-1', changeKinds: ['session'], workflowTriggersAffect: false });
                listener({ serverId: 'home-1', changeKinds: ['machine'], workflowTriggersAffect: false });
            }
        });
        await hook.rerender({ demanded: false });
        await flushHookEffects({ cycles: 2 });
        await hook.rerender({ demanded: true });
        await flushHookEffects({ cycles: 4 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        // A real trigger-affecting wake must immediately re-read.
        await React.act(async () => {
            for (const listener of [...mocks.homeAccountChangeListeners]) {
                listener({ serverId: 'home-1', changeKinds: ['automation'], workflowTriggersAffect: true });
            }
        });
        await flushHookEffects({ cycles: 4 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(2);

        await hook.unmount();
        lifetime.retire();
    });

    it('does not mark a pre-wake in-flight scopeSessionId read as settled when a trigger wake arrives mid-flight (SEC68 M4)', async () => {
        const { invalidateHomeAccountReadJoins } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const lifetime = createLifetime('home-1', 'acc-1');
        mocks.activeLifetime = lifetime;

        let resolveFirstRead!: (value: { sets: never[]; pullRequestLinks: { status: 'ready'; links: never[] } }) => void;
        const firstRead = new Promise<{ sets: never[]; pullRequestLinks: { status: 'ready'; links: never[] } }>(resolve => {
            resolveFirstRead = resolve;
        });
        mocks.listWorkflowTriggerPage
            .mockImplementationOnce(() => firstRead)
            .mockResolvedValue({
                sets: [],
                pullRequestLinks: { status: 'ready', links: [] },
            });

        const hook = await renderHook(
            ({ demanded }: { demanded: boolean }) => useWorkflowTriggerSets({ lifetimeSession: { sessionId: 'sess-m4' } }, undefined, { demanded }),
            { initialProps: { demanded: true } },
        );
        await flushHookEffects({ cycles: 2 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(1);

        // Trigger-affecting wake arrives while read #1 is still in flight.
        await React.act(async () => {
            invalidateHomeAccountReadJoins('home-1');
            for (const listener of [...mocks.homeAccountChangeListeners]) {
                listener({ serverId: 'home-1', changeKinds: ['automation'], workflowTriggersAffect: true });
            }
        });

        // Pre-wake read #1 settles after the wake; it must NOT populate sharedEntry.settled or clear stale.
        await React.act(async () => {
            resolveFirstRead({ sets: [], pullRequestLinks: { status: 'ready', links: [] } });
        });
        await flushHookEffects({ cycles: 4 });

        // Remounting after the pre-wake read settles must NOT reuse pre-wake rows; it must issue a fresh post-wake read.
        await hook.unmount();
        const remounted = await renderHook(
            () => useWorkflowTriggerSets({ lifetimeSession: { sessionId: 'sess-m4' } }, undefined, { demanded: true }),
        );
        await flushHookEffects({ cycles: 4 });
        expect(mocks.listWorkflowTriggerPage).toHaveBeenCalledTimes(2);

        await remounted.unmount();
        lifetime.retire();
    });
});
