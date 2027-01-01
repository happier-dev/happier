import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { buildTaskResourceChangeEntityIdV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, readTriageEntryRouteSegmentV1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import {
    resolvePluginUiClientWorkItemsRegistration,
    type PluginUiClientExecutableRegistrationReader,
} from '@/components/plugins/reactNative/clientExecutableContributions';
import { registerActivePluginAccountDataChangeWatch } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createBoardTaskActionContext } from './boardTaskActionContext';

export type BoardTaskSource = Parameters<typeof resolvePluginUiClientWorkItemsRegistration>[0]['source'];
export type BoardTaskItems = Readonly<{
    refs: readonly BoardItemRefV1[];
    /** Only proven filter discoveries, never unrelated explicit picks. */
    linkedRefs: readonly BoardItemRefV1[];
    items: ReadonlyMap<string, PluginWorkItemV1 | null>;
    complete: boolean;
    /** Every demanded reader has answered, including incomplete or unavailable answers. */
    settled: boolean;
    /** Present while the native Task read is pending or ended incomplete. */
    nativeTasksRead?: 'loading' | 'failed';
    /** Re-read the demanded batch after a source Action, including sources without watch. */
    refresh?: () => void;
}>;

/** The visit's demanded reads and watches share the same public contribution lifetimes. */
export function subscribeBoardTaskItems(input: Parameters<typeof readBoardTaskItems>[0], publish: (items: BoardTaskItems) => void) {
    let stopped = false;
    let watchesComplete = true;
    const states = new Map<BoardTaskSource, { pending: Promise<void> | null; again: boolean; result: BoardTaskItems | null }>();
    const publishCurrent = () => {
        if (stopped || input.signal.aborted) return;
        const refs = new Map<string, BoardItemRefV1>(input.refs.filter(ref => ref.kind === 'task').map(ref => [buildWorkBoardItemKeyV1(ref), ref]));
        const linked = new Map<string, BoardItemRefV1>();
        const items = new Map<string, PluginWorkItemV1 | null>([...refs.keys()].map(key => [key, null]));
        let complete = watchesComplete;
        let settled = true;
        let nativeTasksRead: BoardTaskItems['nativeTasksRead'];
        for (const source of input.sources) {
            const state = states.get(source);
            if (!state) continue;
            if (input.includeNativeTaskFacts && source.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1) {
                if (state.pending || !state.result) nativeTasksRead = 'loading';
                else if (!state.result.complete) nativeTasksRead ??= 'failed';
            }
            if (!state.result) { complete = false; settled = false; continue; }
            complete &&= state.result.complete;
            for (const ref of state.result.refs) refs.set(buildWorkBoardItemKeyV1(ref), ref);
            for (const ref of state.result.linkedRefs) linked.set(buildWorkBoardItemKeyV1(ref), ref);
            for (const [key, item] of state.result.items) items.set(key, item);
        }
        publish({ refs: [...refs.values()], linkedRefs: [...linked.values()], items, complete, settled,
            ...(nativeTasksRead ? { nativeTasksRead } : {}) });
    };
    const refreshSource = (source: BoardTaskSource): Promise<void> => {
        const state = states.get(source);
        if (!state || stopped || input.signal.aborted) return Promise.resolve();
        if (state.pending) { state.again = true; return state.pending; }
        const refs = input.refs.filter(ref => ref.kind === 'task' && ref.pluginId === source.pluginId);
        const publishesRefresh = input.includeNativeTaskFacts === true && source.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1;
        state.pending = (async () => {
            do {
                state.again = false;
                try {
                    state.result = await readBoardTaskItems({ ...input, refs, sources: [source] });
                } catch {
                    state.result = { refs, linkedRefs: [], items: new Map(), complete: false, settled: true };
                }
                if (!publishesRefresh) publishCurrent();
            } while (state.again && !stopped && !input.signal.aborted);
        })().finally(() => {
            state.pending = null;
            if (publishesRefresh) publishCurrent();
        });
        if (publishesRefresh && state.result !== null) publishCurrent();
        return state.pending;
    };
    const itemIdsByPluginId = new Map<string, string[]>();
    for (const ref of input.refs) {
        if (ref.kind !== 'task' || !areServerProfileIdentifiersEquivalent(ref.qualifiedId.serverId, input.serverId)) continue;
        let idsForPlugin = itemIdsByPluginId.get(ref.pluginId);
        if (!idsForPlugin) {
            idsForPlugin = [];
            itemIdsByPluginId.set(ref.pluginId, idsForPlugin);
        }
        idsForPlugin.push(ref.qualifiedId.id);
    }
    const stops: (() => void)[] = [];
    for (const source of input.sources) {
        const registration = resolvePluginUiClientWorkItemsRegistration({ source, platform: input.platform, reader: input.reader });
        const itemIds = itemIdsByPluginId.get(source.pluginId) ?? [];
        if (itemIds.length === 0 && input.sessions.length === 0) continue;
        states.set(source, { pending: null, again: false, result: null });
        try {
            if (registration?.watch) {
                const owner = createBoardTaskActionContext({ ...input, source, registration: registration.registration });
                try {
                    const stop = registration.watch({ serverId: input.serverId, itemIds,
                        sessionIds: input.sessions.map(session => session.sessionId) }, () => { void refreshSource(source); }, owner.context);
                    stops.push(() => { try { stop(); } finally { owner.dispose(); } });
                } catch (error) { owner.dispose(); throw error; }
            }
            // Native Tasks publish Account changes independently of the plugin's relation watches.
            const lifetime = registration?.registration.accountLifetime ?? input.accountLifetime;
            if (registration && lifetime && source.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1) {
                const nativeTaskKey = (id: string) => {
                    const entry = readTriageEntryRouteSegmentV1(id);
                    if (!entry || !isInternalTaskReferenceV1(entry)) return null;
                    const ownerAccountId = internalTaskOwnerAccountIdV1(entry, lifetime.scope.accountId);
                    return ownerAccountId ? buildTaskResourceChangeEntityIdV1({ ownerAccountId, taskId: entry.entryId }) : null;
                };
                const pickedKeys = new Set(itemIds.map(nativeTaskKey).filter(key => key !== null));
                if (pickedKeys.size > 0 || input.sessions.length > 0) {
                    const watch = registerActivePluginAccountDataChangeWatch({ pluginId: source.pluginId,
                        selection: { kind: 'internalTasks' }, lifetime, onInvalidated: change => {
                            // Session Work also discovers newly assigned Tasks. The pushed event carries
                            // Task addresses, so ask the owner once to determine current membership.
                            if (change === undefined || (input.includeNativeTaskFacts && input.sessions.length > 0
                                && change.kind === 'internalTasks')) {
                                void refreshSource(source);
                            } else if (change.kind === 'internalTasks') {
                                const changedKeys = new Set(change.tasks.map(buildTaskResourceChangeEntityIdV1));
                                const linkedRefs = states.get(source)?.result?.linkedRefs ?? [];
                                if ([...changedKeys].some(key => pickedKeys.has(key))
                                    || linkedRefs.some(ref => {
                                        if (ref.kind !== 'task') return false;
                                        const key = nativeTaskKey(ref.qualifiedId.id);
                                        return key !== null && changedKeys.has(key);
                                    })) void refreshSource(source);
                            }
                        } });
                    stops.push(watch.dispose);
                }
            }
        } catch { watchesComplete = false; states.delete(source); }
    }
    const refresh = async () => { await Promise.all([...states.keys()].map(refreshSource)); if (states.size === 0) publishCurrent(); };
    void refresh();
    return { refresh, stop() { if (stopped) return; stopped = true; for (const stop of stops) stop(); } };
}

/** Resolves only demanded work through the existing current client registration; stores no task data. */
export async function readBoardTaskItems(input: Readonly<{
    serverId: string;
    includeNativeTaskFacts?: true;
    /** The Session hosting this read, even when its Work also includes reports. */
    sessionId?: string;
    refs: readonly BoardItemRefV1[];
    sessions: readonly Readonly<{ serverId: string; sessionId: string }>[];
    sources: readonly BoardTaskSource[];
    platform: Parameters<typeof resolvePluginUiClientWorkItemsRegistration>[0]['platform'];
    reader?: PluginUiClientExecutableRegistrationReader;
    signal: AbortSignal;
    accountLifetime?: Parameters<typeof createBoardTaskActionContext>[0]['accountLifetime'];
    pluginUiProjection?: Parameters<typeof createBoardTaskActionContext>[0]['pluginUiProjection'];
}>): Promise<BoardTaskItems> {
    const refs = new Map(input.refs.filter(ref => ref.kind === 'task').map(ref => [buildWorkBoardItemKeyV1(ref), ref]));
    const items = new Map<string, PluginWorkItemV1 | null>([...refs.keys()].map(key => [key, null]));
    const linkedRefs = new Map<string, BoardItemRefV1>();
    const sessionIdSet = new Set<string>();
    for (const session of input.sessions) {
        if (areServerProfileIdentifiersEquivalent(session.serverId, input.serverId)) {
            sessionIdSet.add(session.sessionId);
        }
    }
    const sessionIds = [...sessionIdSet];
    const selectedByPluginId = new Map<string, Extract<BoardItemRefV1, { kind: 'task' }>[]>();
    for (const ref of refs.values()) {
        if (ref.kind !== 'task' || !areServerProfileIdentifiersEquivalent(ref.qualifiedId.serverId, input.serverId)) continue;
        let list = selectedByPluginId.get(ref.pluginId);
        if (!list) {
            list = [];
            selectedByPluginId.set(ref.pluginId, list);
        }
        list.push(ref);
    }
    const results = await Promise.all(input.sources.map(async source => {
        const selected = selectedByPluginId.get(source.pluginId) ?? [];
        const result: { entries: [string, PluginWorkItemV1 | null][]; linked: Extract<BoardItemRefV1, { kind: 'task' }>[]; complete: boolean } = {
            entries: [], linked: [], complete: true,
        };
        if (selected.length === 0 && sessionIds.length === 0) return result;
        const registration = resolvePluginUiClientWorkItemsRegistration({ source, platform: input.platform, reader: input.reader });
        if (!registration) return { ...result, complete: false };
        let owner: ReturnType<typeof createBoardTaskActionContext> | undefined;
        try {
            owner = createBoardTaskActionContext({ ...input, source, registration: registration.registration });
            const selectedById = new Map<string, Extract<BoardItemRefV1, { kind: 'task' }>[]>();
            const selectedItemIds: string[] = [];
            for (const ref of selected) {
                selectedItemIds.push(ref.qualifiedId.id);
                let bucket = selectedById.get(ref.qualifiedId.id);
                if (!bucket) {
                    bucket = [];
                    selectedById.set(ref.qualifiedId.id, bucket);
                }
                bucket.push(ref);
            }
            const includeNativeTaskFacts = source.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
                ? input.includeNativeTaskFacts : undefined;
            const { discovery, resolved } = await registration.read({ serverId: input.serverId, sessionIds,
                itemIds: selectedItemIds, includeNativeTaskFacts }, owner.context);
            result.complete = discovery.complete;
            const linked = discovery.itemIds;
            const linkedSet = new Set(linked);
            const ids = [...new Set([...selectedItemIds, ...linked])];
            input.signal.throwIfAborted();
            for (const id of ids) {
                const item = resolved[id] ?? null;
                const explicit = selectedById.get(id);
                if (explicit) {
                    for (const ref of explicit) result.entries.push([buildWorkBoardItemKeyV1(ref), item]);
                }
                if (!item || !linkedSet.has(id)) continue;
                // Session Work uses the built-in Task source's admitted job membership.
                if (!includeNativeTaskFacts || !item.task) {
                    const linkedToSession = item.linkedSessions.some(session =>
                        areServerProfileIdentifiersEquivalent(session.serverId, input.serverId) && sessionIdSet.has(session.sessionId));
                    const assigneeSessionId = item.task?.assigneeSessionId;
                    if (!linkedToSession && !(assigneeSessionId !== undefined && sessionIdSet.has(assigneeSessionId))) continue;
                }
                const ref: Extract<BoardItemRefV1, { kind: 'task' }> = explicit?.[0] ?? { kind: 'task', pluginId: source.pluginId, qualifiedId: { serverId: input.serverId, id } };
                const key = buildWorkBoardItemKeyV1(ref);
                result.linked.push(ref);
                result.entries.push([key, item]);
            }
        } catch (error) {
            if (input.signal.aborted) throw error;
            return { ...result, entries: [], linked: [], complete: false };
        } finally { owner?.dispose(); }
        return result;
    }));
    input.signal.throwIfAborted();
    // Source order, not network completion order, determines the Board's discovery order.
    for (const result of results) {
        for (const [key, item] of result.entries) items.set(key, item);
        for (const ref of result.linked) {
            const key = buildWorkBoardItemKeyV1(ref);
            refs.set(key, ref);
            linkedRefs.set(key, ref);
        }
    }
    return { refs: [...refs.values()], linkedRefs: [...linkedRefs.values()], items, complete: results.every(result => result.complete), settled: true };
}
