import {
    mkdir,
    mkdtemp,
    realpath,
    rm,
    symlink,
    writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
    FSWatcher,
    WatchListener,
    WatchOptions,
} from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createExternalSessionObservationReconciler,
    type ExternalSessionObservationLinkIdentity,
    type ExternalSessionObservationResourceIdentity,
} from './createExternalSessionObservationReconciler';

const watchBoundary = vi.hoisted(() => ({
    watch: vi.fn(),
    statSync: vi.fn(),
}));

vi.mock('node:fs', async () => {
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
    watchBoundary.statSync.mockImplementation(actual.statSync);
    return {
        ...actual,
        watch: watchBoundary.watch,
        statSync: watchBoundary.statSync,
    };
});

type PhysicalRegistration = Readonly<{
    path: string;
    options: WatchOptions;
    listener: WatchListener<string>;
    close: ReturnType<typeof vi.fn>;
    errorListeners: Array<(error: Error) => void>;
}>;

const fixtureRoots: string[] = [];

beforeEach(async () => {
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
    watchBoundary.statSync.mockImplementation(actual.statSync);
});

function createFakeWatchBoundary(): PhysicalRegistration[] {
    const registrations: PhysicalRegistration[] = [];
    watchBoundary.watch.mockReset();
    watchBoundary.watch.mockImplementation((
        path: string,
        options: WatchOptions,
        listener?: WatchListener<string>,
    ): FSWatcher => {
        const errorListeners: Array<(error: Error) => void> = [];
        const changeListeners: WatchListener<string>[] = listener ? [listener] : [];
        const close = vi.fn();
        const watcher = {
            close,
            on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
                if (event === 'error') {
                    errorListeners.push(error => callback(error));
                }
                if (event === 'change') changeListeners.push((kind, name) => callback(kind, name));
                return watcher;
            }),
        } as unknown as FSWatcher;
        registrations.push({
            path,
            options,
            listener: (kind, name) => { for (const notify of changeListeners) notify(kind, name); },
            close,
            errorListeners,
        });
        return watcher;
    });
    return registrations;
}

async function createHome(name: string) {
    const root = await realpath(
        await mkdtemp(join(tmpdir(), `happier-topology-pool-${name}-`)),
    );
    fixtureRoots.push(root);
    const home = join(root, 'codex-home');
    const sessions = join(home, 'sessions');
    const archivedSessions = join(home, 'archived_sessions');
    await Promise.all([
        mkdir(sessions, { recursive: true }),
        mkdir(archivedSessions, { recursive: true }),
    ]);
    return { home, sessions, archivedSessions };
}

function resource(
    key: string,
): ExternalSessionObservationResourceIdentity {
    return {
        pluginId: 'happier.codex',
        agentLocalId: 'codex',
        occurrenceId: 'generation-1',
        resourceKey: key,
    };
}

function link(
    sessionId: string,
    home: Awaited<ReturnType<typeof createHome>>,
): ExternalSessionObservationLinkIdentity {
    return {
        sessionId,
        linkGeneration: 'link-generation-1',
        linkKey: `native-${sessionId}`,
        linkedSource: {
            source: {
                kind: 'codexHome',
                home: 'user',
                homePath: home.home,
            },
            remoteSessionId: `native-${sessionId}`,
            linkData: {},
        },
        changeObservation: 'watch_file_changes',
        watchFileChanges: {
            files: [join(home.sessions, `${sessionId}.jsonl`)],
            topologyDirectories: [
                home.sessions,
                home.archivedSessions,
            ],
        },
    };
}

async function addHome(
    reconciler: ReturnType<typeof createExternalSessionObservationReconciler>,
    home: Awaited<ReturnType<typeof createHome>>,
    index: number,
): Promise<ExternalSessionObservationLinkIdentity> {
    const watchedLink = link(`session-${index}`, home);
    await reconciler.reconcileLink({
        resource: resource(`codex-home-${index}`),
        link: watchedLink,
        demand: {
            passiveEvent: true,
            persistedPolicy: false,
            fallbackDemand: false,
        },
        onFacts: () => {},
    });
    return watchedLink;
}

afterEach(async () => {
    await Promise.all(fixtureRoots.splice(0).map((root) =>
        rm(root, { recursive: true, force: true })
    ));
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('External Sessions topology physical watcher pooling', () => {
    it('keeps accounting delivery live when an admitted directory attachment fails', async () => {
        const registrations = createFakeWatchBoundary();
        const home = await createHome('accounting-directory-failure');
        const file = join(home.sessions, 'accounting.jsonl');
        const changes: string[] = [];
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => ({ dispose() {} }),
        });
        const subscription = await reconciler.registerAccountingSource({
            resource: resource('accounting-directory-failure'),
            source: { kind: 'codexHome', home: 'user', homePath: home.home },
            changeObservation: 'watch_file_changes',
            watchFileChanges: { files: [file], topologyDirectories: [home.sessions] },
            onChange: change => { if (change.changedFile) changes.push(change.changedFile); },
        });
        try {
            const directory = registrations.find(item => item.path === home.sessions && item.options.recursive !== undefined);
            expect(directory).toBeDefined();
            for (const onError of directory!.errorListeners) onError(Object.assign(new Error('watch unavailable'), { code: 'EMFILE' }));
            await vi.waitFor(() => {
                const fallback = registrations.find(item => item.path === home.sessions && item.options.recursive === undefined);
                fallback?.listener('change', 'accounting.jsonl');
                expect(changes).toContain(file);
            });
            await subscription.dispose();
            const delivered = changes.length;
            for (const item of registrations) item.listener('change', 'accounting.jsonl');
            expect(changes).toHaveLength(delivered);
        } finally { await subscription.dispose(); await reconciler.dispose(); }
    });

    it('keeps concurrent accounting demand and independent disposal through yielding admission', async () => {
        const home = await createHome('concurrent-admission');
        const watched = new Set<string>();
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => { throw new Error('No passive observer is demanded'); },
            // Native attachment lifetime is the substituted OS boundary.
            watchFile: file => { watched.add(file); return () => { watched.delete(file); }; },
        });
        const demand = (files: readonly string[]) => ({
            resource: resource('concurrent-accounting'),
            source: { kind: 'codexHome' as const, home: 'user' as const, homePath: home.home },
            changeObservation: 'watch_file_changes' as const,
            watchFileChanges: { files: [...files] }, onChange: () => {},
        });
        const first = join(home.sessions, 'first.jsonl');
        const second = join(home.sessions, 'second.jsonl');
        const subscriptions = await Promise.all([
            reconciler.registerAccountingSource(demand([])),
            reconciler.registerAccountingSource(demand([first])),
            reconciler.registerAccountingSource(demand([second])),
        ]);
        try {
            expect([...watched].sort()).toEqual([first, second].sort());
            await subscriptions[1]!.dispose();
            expect([...watched]).toEqual([second]);
        } finally {
            await Promise.all(subscriptions.map(subscription => subscription.dispose()));
            await reconciler.dispose();
        }
    });

    it('admits a large native file set without monopolizing the event loop', async () => {
        createFakeWatchBoundary();
        const home = await createHome('admission-yield');
        // Missing native files remain valid watch demand: their later creation
        // is observed by the same parent attachment. Real stat/I/O stays live.
        const files = Array.from({ length: 20_000 }, (_, i) => join(home.sessions, `${i}.jsonl`));
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => { throw new Error('No passive observer is demanded'); },
        });
        watchBoundary.statSync.mockClear();
        let registeredAtHeartbeat = 0;
        const heartbeat = new Promise<void>(resolve => setImmediate(() => {
            registeredAtHeartbeat = watchBoundary.statSync.mock.calls
                .filter(([path]) => typeof path === 'string' && path.endsWith('.jsonl')).length;
            resolve();
        }));
        const admission = reconciler.registerAccountingSource({
            resource: resource('large-accounting'), source: { kind: 'codexHome', home: 'user', homePath: home.home },
            changeObservation: 'watch_file_changes', watchFileChanges: { files }, onChange: () => {},
        });
        try {
            await heartbeat;
            // This is a yield contract, not a guessed millisecond cutoff: the
            // daemon heartbeat must run during admission, before all 20k stats.
            expect(registeredAtHeartbeat).toBeLessThan(files.length);
        } finally {
            await (await admission).dispose();
            await reconciler.dispose();
        }
    });

    it('covers nested native topology once and retains independent sibling roots', async () => {
        const registrations = createFakeWatchBoundary();
        const home = await createHome('nested-accounting');
        const day = join(home.sessions, '2026', '10', '19');
        const sibling = `${home.sessions}-other`;
        await Promise.all([mkdir(day, { recursive: true }), mkdir(sibling)]);
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => { throw new Error('No passive observer is demanded'); },
            watchFile: () => () => {},
        });
        const changed = vi.fn();
        const source = { kind: 'codexHome', home: 'user', homePath: home.home } as const;
        const nested = await reconciler.registerAccountingSource({
            resource: resource('nested-accounting'), source, changeObservation: 'watch_file_changes',
            watchFileChanges: { files: [], topologyDirectories: [day] }, onChange: changed,
        });
        const ancestor = await reconciler.registerAccountingSource({
            resource: resource('nested-accounting'), source, changeObservation: 'watch_file_changes',
            watchFileChanges: { files: [], topologyDirectories: [home.sessions, join(home.sessions, '2026'),
                join(home.sessions, '2026', '10'), home.archivedSessions, sibling] }, onChange: changed,
        });
        try {
            const liveRecursivePaths = () => registrations.filter(row => row.options.recursive !== undefined && row.close.mock.calls.length === 0)
                .map(row => row.path).sort();
            await vi.waitFor(() => expect(liveRecursivePaths()).toEqual((process.platform === 'darwin' || process.platform === 'win32'
                ? [home.sessions, home.archivedSessions, sibling]
                : [home.sessions, join(home.sessions, '2026'), join(home.sessions, '2026', '10'), day, home.archivedSessions, sibling]).sort()));
            const root = registrations.find(row => row.path === home.sessions && row.options.recursive !== undefined)!;
            await writeFile(join(day, 'new.jsonl'), '');
            root.listener('rename', join('2026', '10', '19', 'new.jsonl'));
            await vi.waitFor(() => expect(changed).toHaveBeenCalledWith({ reason: 'file_changed', changedFile: join(day, 'new.jsonl') }));
            await ancestor.dispose();
            // Removing the covering demand must restore the still-demanded
            // nested watch, including its own deletion/recreation sentinel.
            await vi.waitFor(() => expect(liveRecursivePaths()).toEqual([day]));
        } finally {
            await ancestor.dispose();
            await nested.dispose();
            await reconciler.dispose();
        }
    });

    it.each(['target', 'parent'] as const)(
        'reacquires the complete watcher batch after a transient %s error only when demand re-enters',
        async (failedWatcherKind) => {
            vi.useFakeTimers({
                toFake: ['setTimeout', 'clearTimeout'],
            });
            const registrations = createFakeWatchBoundary();
            const reconcileResource = vi.fn(async (input: Readonly<{
                purpose: 'observation_evidence' | 'resource_descriptors';
                resource: ExternalSessionObservationResourceIdentity;
                links: readonly ExternalSessionObservationLinkIdentity[];
            }>) => input.purpose === 'resource_descriptors'
                ? {
                    purpose: 'resource_descriptors' as const,
                    outcomes: input.links.map((current) => ({
                        kind: 'described' as const,
                        descriptor: {
                            resourceKey: input.resource.resourceKey,
                            linkKey: current.linkKey,
                            changeObservation: 'watch_file_changes' as const,
                            watchFileChanges: current.watchFileChanges!,
                        },
                    })),
                }
                : {
                    purpose: 'observation_evidence' as const,
                    outcomes: [],
                });
            const reconciler = createExternalSessionObservationReconciler({
                acquireObserver: vi.fn(async () => ({ dispose: vi.fn() })),
                watchFile: vi.fn(() => vi.fn()),
                reconcileResource,
            });
            const home = await createHome(`recover-${failedWatcherKind}`);
            const watchedLink = await addHome(reconciler, home, 1);
            await Promise.resolve();
            await Promise.resolve();
            expect(registrations).toHaveLength(3);
            reconcileResource.mockClear();

            const failedRegistration = registrations.find(
                ({ path, options }) => failedWatcherKind === 'target'
                    ? path === home.sessions && options.recursive !== undefined
                    : path === home.home && options.recursive === undefined,
            );
            expect(failedRegistration).toBeDefined();
            for (const onError of failedRegistration?.errorListeners ?? []) {
                onError(Object.assign(new Error('descriptor limit'), {
                    code: 'EMFILE',
                }));
            }
            await Promise.resolve();
            await Promise.resolve();

            expect(registrations).toHaveLength(3);
            expect(vi.getTimerCount()).toBe(0);
            expect(reconcileResource).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(120_000);
            expect(registrations).toHaveLength(3);
            expect(reconcileResource).not.toHaveBeenCalled();

            await addHome(reconciler, home, 1);
            await Promise.resolve();
            await Promise.resolve();
            await new Promise<void>((resolve) => setImmediate(resolve));
            await Promise.resolve();

            expect(registrations).toHaveLength(6);
            await vi.waitFor(() => expect(reconcileResource).toHaveBeenCalledOnce());
            expect(reconcileResource).toHaveBeenCalledWith(
                expect.objectContaining({
                    purpose: 'resource_descriptors',
                    links: [expect.objectContaining({
                        sessionId: watchedLink.sessionId,
                    })],
                }),
            );
            for (const registration of registrations.slice(0, 3)) {
                expect(registration.close).toHaveBeenCalledOnce();
            }

            await reconciler.removeLink(watchedLink);
            await reconciler.dispose();
            for (const registration of registrations.slice(3)) {
                expect(registration.close).toHaveBeenCalledOnce();
            }
        },
    );

    it('holds persistent EMFILE recovery until a later demand reconciliation, then catches up once', async () => {
        vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout'],
        });
        const registrations: PhysicalRegistration[] = [];
        let failRecursiveAttachments = true;
        watchBoundary.watch.mockReset();
        watchBoundary.watch.mockImplementation((
            path: string,
            options: WatchOptions,
            listener: WatchListener<string>,
        ): FSWatcher => {
            if (options.recursive !== undefined && failRecursiveAttachments) {
                throw Object.assign(new Error('descriptor limit'), {
                    code: 'EMFILE',
                });
            }
            const errorListeners: Array<(error: Error) => void> = [];
            const close = vi.fn();
            const watcher = {
                close,
                on: vi.fn((event: string, callback: (error: Error) => void) => {
                    if (event === 'error') {
                        errorListeners.push(callback);
                    }
                    return watcher;
                }),
            } as unknown as FSWatcher;
            registrations.push({
                path,
                options,
                listener,
                close,
                errorListeners,
            });
            return watcher;
        });
        const reconcileResource = vi.fn(async (input: Readonly<{
            purpose: 'observation_evidence' | 'resource_descriptors';
            resource: ExternalSessionObservationResourceIdentity;
            links: readonly ExternalSessionObservationLinkIdentity[];
        }>) => input.purpose === 'resource_descriptors'
            ? {
                purpose: 'resource_descriptors' as const,
                outcomes: input.links.map((current) => ({
                    kind: 'described' as const,
                    descriptor: {
                        resourceKey: input.resource.resourceKey,
                        linkKey: current.linkKey,
                        changeObservation: 'watch_file_changes' as const,
                        watchFileChanges: current.watchFileChanges!,
                    },
                })),
            }
            : {
                purpose: 'observation_evidence' as const,
                outcomes: [],
            });
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: vi.fn(async () => ({ dispose: vi.fn() })),
            watchFile: vi.fn(() => vi.fn()),
            reconcileResource,
        });
        const home = await createHome('persistent-emfile');
        const watchedLink = await addHome(reconciler, home, 1);

        // The first terminal attachment failure can retire the batch while a
        // sibling is still validating its directory. Observe the failed batch
        // and its disposal without requiring that sibling to call fs.watch.
        const attemptedPaths = watchBoundary.watch.mock.calls.map(([path]) => path);
        expect(attemptedPaths.some(path => path === home.sessions || path === home.archivedSessions)).toBe(true);
        expect(new Set(attemptedPaths).size).toBe(attemptedPaths.length);
        const [failedSentinel] = registrations;
        expect(registrations.map(registration => registration.path)).toEqual([home.home]);
        expect(failedSentinel!.close).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
        expect(reconcileResource).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(120_000);
        expect(watchBoundary.watch.mock.calls.map(([path]) => path)).toEqual(attemptedPaths);
        expect(vi.getTimerCount()).toBe(0);
        expect(reconcileResource).not.toHaveBeenCalled();

        failRecursiveAttachments = false;
        await addHome(reconciler, home, 1);

        expect(registrations.slice(1).map(registration => registration.path).sort())
            .toEqual([home.home, home.sessions, home.archivedSessions].sort());
        await vi.waitFor(() => expect(reconcileResource).toHaveBeenCalledOnce());
        expect(vi.getTimerCount()).toBe(0);

        await reconciler.removeLink(watchedLink);
        await reconciler.dispose();
        for (const registration of registrations) {
            expect(registration.close).toHaveBeenCalledOnce();
        }
    });

    it('uses one parent sentinel plus two recursive target watchers per Codex home', async () => {
        const registrations = createFakeWatchBoundary();
        const reconcileResource = vi.fn(async (input: Readonly<{
            purpose: 'observation_evidence' | 'resource_descriptors';
            resource: ExternalSessionObservationResourceIdentity;
            links: readonly ExternalSessionObservationLinkIdentity[];
        }>) => input.purpose === 'resource_descriptors'
            ? {
                purpose: 'resource_descriptors' as const,
                outcomes: input.links.map((current) => ({
                    kind: 'described' as const,
                    descriptor: {
                        resourceKey: input.resource.resourceKey,
                        linkKey: current.linkKey,
                        changeObservation: 'watch_file_changes' as const,
                        watchFileChanges: current.watchFileChanges!,
                    },
                })),
            }
            : {
                purpose: 'observation_evidence' as const,
                outcomes: [],
            });
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: vi.fn(async () => ({ dispose: vi.fn() })),
            watchFile: vi.fn(() => vi.fn()),
            reconcileResource,
        });
        const firstHome = await createHome('one');
        const firstLink = await addHome(reconciler, firstHome, 1);

        expect(registrations).toHaveLength(3);
        expect(registrations.filter(({ path, options }) =>
            path === firstHome.home && options.recursive === undefined
        )).toHaveLength(1);
        expect(registrations.filter(({ path, options }) =>
            (
                path === firstHome.sessions
                || path === firstHome.archivedSessions
            )
            && options.recursive !== undefined
        )).toHaveLength(2);

        const firstParentRegistration = registrations.find(
            ({ path, options }) =>
                path === firstHome.home && options.recursive === undefined,
        );
        expect(firstParentRegistration).toBeDefined();
        firstParentRegistration?.listener('rename', 'archived_sessions');
        await vi.waitFor(() => {
            expect(registrations.filter(({ path, options }) =>
                path === firstHome.archivedSessions
                && options.recursive !== undefined
            )).toHaveLength(2);
        });
        expect(registrations.filter(({ path, options }) =>
            path === firstHome.sessions && options.recursive !== undefined
        )).toHaveLength(1);

        await rm(firstHome.sessions, { recursive: true });
        firstParentRegistration?.listener('rename', 'sessions');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(registrations.filter(({ path, options }) =>
            path === firstHome.sessions && options.recursive !== undefined
        )).toHaveLength(1);

        const outside = join(firstHome.home, 'outside');
        await mkdir(outside);
        await symlink(outside, firstHome.sessions, 'dir');
        firstParentRegistration?.listener('rename', 'sessions');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(registrations.filter(({ path, options }) =>
            path === firstHome.sessions && options.recursive !== undefined
        )).toHaveLength(1);

        await rm(firstHome.sessions);
        await mkdir(firstHome.sessions);
        firstParentRegistration?.listener('rename', 'sessions');
        await vi.waitFor(() => {
            expect(registrations.filter(({ path, options }) =>
                path === firstHome.sessions && options.recursive !== undefined
            )).toHaveLength(2);
        });

        const secondHome = await createHome('two');
        const secondLink = await addHome(reconciler, secondHome, 2);
        await vi.waitFor(() => {
            expect(registrations.filter(({ path, options }) =>
                path === secondHome.home && options.recursive === undefined
            )).toHaveLength(1);
            expect(registrations.filter(({ path, options }) =>
                (
                    path === secondHome.sessions
                    || path === secondHome.archivedSessions
                )
                && options.recursive !== undefined
            )).toHaveLength(2);
        });

        await reconciler.removeLink(firstLink);
        await reconciler.removeLink(secondLink);
        await reconciler.dispose();
        await reconciler.dispose();
        for (const registration of registrations) {
            expect(registration.close).toHaveBeenCalledTimes(1);
        }

        const reconciliationCountAfterDispose =
            reconcileResource.mock.calls.length;
        for (const registration of registrations) {
            registration.listener('rename', 'late.jsonl');
            for (const onError of registration.errorListeners) {
                onError(new Error('late watcher error'));
            }
        }
        const registrationCountAfterDispose = registrations.length;
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(registrations).toHaveLength(registrationCountAfterDispose);
        expect(reconcileResource).toHaveBeenCalledTimes(
            reconciliationCountAfterDispose,
        );
    });
});
