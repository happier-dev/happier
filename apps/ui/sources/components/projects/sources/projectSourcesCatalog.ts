import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import { observeProjectSources } from './observeProjectSources';
import { createProjectSourcesController, type ProjectSourcesCatalog, type ReadProjectSourcesCatalog, type ProjectSourcesState } from './projectSourcesController';

type Execute = Parameters<typeof createProjectSourcesController>[1];
type Query = {
    controller: ReturnType<typeof createProjectSourcesController>;
    catalog: ProjectSourcesCatalog;
    subscribers: number;
    stopChanges(): void;
    observation: { demanded: boolean; stop(): void } | null;
    retainedGeneration: number | undefined;
};

/** One authorized query owner per Account lifetime; editors never own its list transport. */
export function createProjectSourcesCatalog(lifetime: ServerAccountScopeLifetime, execute: Execute) {
    const queries = new Map<string, Query>();
    const sources = new Map<string, Readonly<{ controller: ReturnType<typeof createProjectSourcesController>;
        demand(): () => void; settle(): Promise<ProjectSourcesState['current']>; dispose(): void }>>();
    let demand = 0;
    function observe(entry: Query) {
        const demanded = demand > 0 && entry.subscribers > 0;
        if (entry.observation?.demanded === demanded) return;
        entry.observation?.stop();
        // A retained focused-Home list can learn that it is stale without
        // demanding a connection or reading rows while nobody presents it.
        entry.observation = demanded || entry.retainedGeneration !== undefined ? {
            demanded,
            stop: observeProjectSources(entry.controller, undefined, () => {
                entry.retainedGeneration = undefined;
                if (demanded) void entry.catalog.load();
            }, demanded),
        } : null;
    }
    function disposeQueries() {
        for (const entry of queries.values()) {
            entry.observation?.stop(); entry.stopChanges();
            entry.controller.retireCatalog(); entry.controller.dispose();
        }
        queries.clear();
        for (const source of sources.values()) source.dispose();
        sources.clear();
    }
    const read: ReadProjectSourcesCatalog = (query, audience, sharedWithTeamId, limit) => {
        const key = JSON.stringify([query, audience ?? null, sharedWithTeamId ?? null, limit ?? null]);
        const existing = queries.get(key);
        if (existing) return existing.catalog;
        const owner = createProjectSourcesController(lifetime.scope, execute, undefined, undefined, sharedWithTeamId, limit);
        const catalog: ProjectSourcesCatalog = {
            getSnapshot: owner.getSnapshot,
            subscribe(listener) {
                entry.subscribers += 1;
                observe(entry);
                const stop = owner.subscribe(listener);
                let subscribed = true;
                return () => {
                    if (!subscribed) return;
                    subscribed = false; stop(); entry.subscribers -= 1;
                    if (entry.subscribers !== 0) return;
                    observe(entry);
                    // Keep the ordinary Account and Team catalogs available for navigation.
                    // Searches and audience filters have no reader after the last unsubscribe.
                    if ((query !== '' || audience !== undefined) && queries.get(key) === entry) {
                        entry.stopChanges(); owner.retireCatalog('source_query_retired'); owner.dispose(); queries.delete(key);
                    }
                };
            },
            async load(nextQuery = query, cursor, nextAudience = audience, readMode) {
                if (!lifetime.isCurrent()) return;
                const focusedHome = query === '' && audience === undefined && sharedWithTeamId === undefined && limit === undefined && !cursor
                    ? getActiveServerSnapshot() : null;
                const generation = focusedHome && areServerProfileIdentifiersEquivalent(focusedHome.serverId, lifetime.scope.serverId)
                    ? focusedHome.generation : undefined;
                const { status } = owner.getSnapshot();
                if (readMode === 'reuse-retained' && generation !== undefined && entry.retainedGeneration === generation && status === 'ready') return;
                if (cursor || status !== 'loading') entry.retainedGeneration = generation;
                observe(entry);
                await owner.load(nextQuery, cursor, nextAudience);
            },
            acknowledgeCatalog: (source, created) => {
                if (!lifetime.isCurrent()) return;
                for (const query of queries.values()) query.controller.acknowledgeCatalog(source, created);
            },
            removeCatalogSource: (sourceId, issue) => {
                for (const query of queries.values()) query.controller.removeCatalogSource(sourceId, issue);
            },
        };
        const stopChanges = owner.subscribe(() => {
            const state = owner.getSnapshot();
            if (sharedWithTeamId !== undefined || limit !== undefined || state.status !== 'ready' || !state.coverage.complete || state.catalogQuery !== '' || state.catalogAudience !== undefined) return;
            const visible = new Map(state.rows.map(source => [source.id, source]));
            // A full authorized inventory settles absence for every filtered projection too.
            for (const query of queries.values()) if (query.controller !== owner) {
                for (const row of query.controller.getSnapshot().rows) {
                    const current = visible.get(row.id);
                    if (current) query.controller.acknowledgeCatalog(current);
                    else query.controller.removeCatalogSource(row.id, 'source_unavailable');
                }
            }
        });
        const entry: Query = { controller: owner, catalog, subscribers: 0, stopChanges, observation: null, retainedGeneration: undefined };
        queries.set(key, entry);
        return catalog;
    };
    const retirement = lifetime.onRetire(disposeQueries);
    return {
        read,
        /** Exact Source details share the Account owner without demanding its inventory. */
        readSource(sourceId: string) {
            const previous = sources.get(sourceId);
            if (previous) return previous;
            const controller = createProjectSourcesController(lifetime.scope, execute);
            let readers = 0;
            let dirty = true;
            let pending: Promise<void> | undefined;
            const load = () => {
                if (dirty && lifetime.isCurrent()) {
                    dirty = false;
                    pending = controller.select(sourceId);
                }
                return pending;
            };
            const retryUnavailable = () => {
                const status = controller.getSnapshot().detailStatus;
                if (status === 'offline' || status === 'refused') dirty = true;
            };
            const observe = (demandHome: boolean) => observeProjectSources(controller, { detailOnly: true }, () => {
                dirty = true;
                if (readers > 0) load();
            }, demandHome);
            let stop = observe(false);
            const owner = {
                controller,
                demand() {
                    readers += 1;
                    if (readers === 1) {
                        stop();
                        stop = observe(true);
                    }
                    retryUnavailable();
                    load();
                    return () => {
                        readers -= 1;
                        if (readers !== 0 || !lifetime.isCurrent()) return;
                        stop();
                        stop = observe(false);
                        // The Home can miss changes without an active reader.
                        dirty = true;
                    };
                },
                async settle() {
                    retryUnavailable();
                    // A push may have replaced the first read while the caller was waiting.
                    while (lifetime.isCurrent()) {
                        const request = load();
                        await request;
                        if (request === pending) {
                            const state = controller.getSnapshot();
                            return lifetime.isCurrent() && state.detailStatus === 'ready' ? state.current : null;
                        }
                    }
                    return null;
                },
                dispose() { stop(); controller.retireCatalog(); controller.dispose(); },
            };
            sources.set(sourceId, owner);
            return owner;
        },
        demand() {
            if (!lifetime.isCurrent()) return () => {};
            demand += 1;
            if (demand === 1) for (const entry of queries.values()) observe(entry);
            return () => {
                demand -= 1;
                if (demand === 0) for (const entry of queries.values()) observe(entry);
            };
        },
        dispose() {
            retirement.dispose();
            disposeQueries();
        },
    };
}

const catalogs = new WeakMap<ServerAccountScopeLifetime, ReturnType<typeof createProjectSourcesCatalog>>();
export function readProjectSourcesCatalog(lifetime: ServerAccountScopeLifetime, execute: Execute) {
    lifetime = readServerAccountScopeOwnerLifetime(lifetime);
    let catalog = catalogs.get(lifetime);
    if (!catalog) { catalog = createProjectSourcesCatalog(lifetime, execute); catalogs.set(lifetime, catalog); }
    return catalog;
}
