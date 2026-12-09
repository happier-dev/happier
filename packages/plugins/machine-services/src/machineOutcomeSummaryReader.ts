import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { MACHINE_OUTCOME_SUMMARY_PREFIX, machineOutcomeSummaryAddress, MACHINE_RESOURCES_OUTCOMES_READ_ACTION_ID_V1,
    type MachineResourceOutcomeV1 } from '@happier-dev/plugin-sdk/events';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { MACHINE_SERVICES_PLUGIN_ID } from './healthSetup.js';

type PendingForSource = { full: boolean; keys: Set<string> };
type Home = { rows: Map<string, readonly MachineResourceOutcomeV1[]>; changedKeys: Set<string>;
    fullRead: boolean; sources: Set<string>; pendingForSource: Map<string, PendingForSource> };
const WAKE_CONCURRENCY = 8;

async function wakeBounded(ids: readonly string[], wake: (sourceInstanceId?: string) => Promise<void>): Promise<void> {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(WAKE_CONCURRENCY, ids.length) }, async () => {
        while (next < ids.length) await wake(ids[next++]!);
    }));
}

/** One demanded retained-summary read per Home. Native settlement owns the
 * facts; this reader applies committed row addresses and existing reset wakes. */
export function createMachineOutcomeSummaryReader(host: BackgroundServiceContext['services']['events']['host']) {
    const homes = new Map<string, Home>();
    let syncSubscriptions: (() => void) | undefined;
    async function syncHome(context: BackgroundServiceContext, serverId: string, sourceInstanceId: string): Promise<Home> {
        let home = homes.get(serverId);
        if (!home) {
            home = { rows: new Map(), changedKeys: new Set(), fullRead: true, sources: new Set(), pendingForSource: new Map() };
            homes.set(serverId, home);
        }
        if (!home.sources.has(sourceInstanceId)) {
            home.sources.add(sourceInstanceId);
            home.pendingForSource.set(sourceInstanceId, { full: true, keys: new Set() });
        }
        syncSubscriptions?.();
        const full = home.fullRead;
        const keys = [...home.changedKeys];
        if (full || keys.length) {
            home.fullRead = false;
            for (const key of keys) home.changedKeys.delete(key);
            try {
                const result = await context.services.actions.execute(MACHINE_RESOURCES_OUTCOMES_READ_ACTION_ID_V1, {
                    serverId, ...(full ? {} : { keys }),
                }, { signal: context.signal });
                context.signal.throwIfAborted();
                if (!('status' in result) || result.status !== 'ready') throw new PluginError({ code: 'target_unavailable',
                    message: 'Retained Machine resource outcomes are unavailable.' });
                // Invalidation arriving during this read stays dirty for the
                // next finite read. Rows absent from a changed-key read vanish.
                // Copy-on-write per changed key avoids cloning unchanged rows.
                const rows = full ? new Map<string, readonly MachineResourceOutcomeV1[]>() : new Map(home.rows);
                const touchedKeys = new Set<string>(full ? [] : keys);
                if (!full) for (const key of keys) rows.delete(key);
                const replaced = new Map<string, MachineResourceOutcomeV1[]>();
                for (const fact of result.outcomes) {
                    const { key } = machineOutcomeSummaryAddress(fact);
                    let values = replaced.get(key);
                    if (!values) { values = []; replaced.set(key, values); }
                    values.push(fact);
                    if (!full) touchedKeys.add(key);
                }
                for (const [key, values] of replaced) rows.set(key, values);
                home.rows = rows;
                if (full) {
                    for (const pending of home.pendingForSource.values()) {
                        pending.full = true;
                        pending.keys.clear();
                    }
                } else {
                    for (const pending of home.pendingForSource.values()) {
                        if (!pending.full) for (const key of touchedKeys) pending.keys.add(key);
                    }
                }
            } catch (error) {
                if (full) home.fullRead = true;
                else for (const key of keys) home.changedKeys.add(key);
                throw error;
            }
        }
        return home;
    }
    return {
        async read(context: BackgroundServiceContext, serverId: string, sourceInstanceId: string) {
            const home = await syncHome(context, serverId, sourceInstanceId);
            const pending = home.pendingForSource.get(sourceInstanceId);
            if (pending) { pending.full = false; pending.keys.clear(); }
            return [...home.rows.values()].flat();
        },
        async readPending(context: BackgroundServiceContext, serverId: string, sourceInstanceId: string, forceFull = false) {
            const home = await syncHome(context, serverId, sourceInstanceId);
            const pending = home.pendingForSource.get(sourceInstanceId);
            if (forceFull || !pending || pending.full) {
                if (pending) { pending.full = false; pending.keys.clear(); }
                return [...home.rows.values()].flat();
            }
            if (pending.keys.size === 0) return [];
            const changed: MachineResourceOutcomeV1[] = [];
            for (const key of pending.keys) {
                const values = home.rows.get(key);
                if (values) for (const item of values) changed.push(item);
            }
            pending.keys.clear();
            return changed;
        },
        retire(definitions: readonly PluginCheckpointedEventSourceDefinitionV1[]) {
            const active = new Set(definitions.map(definition => definition.sourceInstanceId));
            for (const [serverId, home] of homes) {
                for (const id of home.sources) {
                    if (!active.has(id)) {
                        home.sources.delete(id);
                        home.pendingForSource.delete(id);
                    }
                }
                if (!home.sources.size) homes.delete(serverId);
            }
            syncSubscriptions?.();
        },
        subscribeWake(wake: (sourceInstanceId?: string) => Promise<void>) {
            let rows: { dispose(): void } | undefined;
            let resets: { dispose(): void } | undefined;
            syncSubscriptions = () => {
                if (!homes.size) {
                    rows?.dispose(); resets?.dispose(); rows = undefined; resets = undefined;
                } else if (!rows) {
                    rows = host.subscribe({ eventId: '@happier/account/entities-invalidated', scope: { kind: 'account' } }, async event => {
                        const hints = event.payload.accountKvChanges ?? [];
                        if (!hints.length) return;
                        const toWake: string[] = [];
                        for (const home of homes.values()) {
                            let relevant = false;
                            for (const hint of hints) {
                                if ('full' in hint) { home.fullRead = true; relevant = true; }
                                else for (const key of hint.keys) if (key.startsWith(MACHINE_OUTCOME_SUMMARY_PREFIX)) {
                                    home.changedKeys.add(key); relevant = true;
                                }
                            }
                            if (relevant) for (const id of home.sources) toWake.push(id);
                        }
                        if (toWake.length) await wakeBounded(toWake, wake);
                    });
                    resets = host.subscribe({ eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' } }, async event => {
                        if (event.payload.pluginIds && !event.payload.pluginIds.includes(MACHINE_SERVICES_PLUGIN_ID)) return;
                        const toWake: string[] = [];
                        for (const home of homes.values()) {
                            home.fullRead = true;
                            for (const id of home.sources) toWake.push(id);
                        }
                        if (toWake.length) await wakeBounded(toWake, wake);
                    });
                }
            };
            syncSubscriptions();
            return { dispose() { rows?.dispose(); resets?.dispose(); syncSubscriptions = undefined; } };
        },
    };
}
