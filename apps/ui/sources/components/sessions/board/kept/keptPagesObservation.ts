import * as React from 'react';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    buildKeptPagesSurfaceV1,
    buildWidgetSurfaceArtifactIdV1,
    projectWidgetAreaReadExceptionV1,
    readKeptPageEntriesV1,
    WidgetAreaReadFailureDetailsV1Schema,
    WidgetSurfaceReadV1Schema,
    WIDGET_SURFACE_ARTIFACT_KIND_V1,
    type KeptPageEntryV1,
    type WidgetSurfaceRefV1,
} from '@happier-dev/protocol/widgets';

import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { isArtifactWakeAwaitingClassifiedFeed, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

export function keptAreaFailure(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

type Snapshot = Readonly<{
    entries: readonly KeptPageEntryV1[];
    deletedSessions: ReadonlySet<string>;
    /** The first read has answered: only then is "not kept" a fact. */
    settled: boolean;
    loading: boolean;
    failure: ActionExecuteFailure | null;
}>;

const EMPTY: Snapshot = { entries: [], deletedSessions: new Set(), settled: false, loading: false, failure: null };

type KeptAction = Extract<ActionId, 'widgets.item.list' | 'widgets.item.add' | 'widgets.item.inputs.set'>;

/** A held projection of the personal Artifact, shared by every mounted reader of this Account. */
function createObservation(account: ServerAccountScopeLifetime, surface: WidgetSurfaceRefV1) {
    const artifactId = buildWidgetSurfaceArtifactIdV1(surface);
    const listeners = new Set<() => void>();
    let snapshot = EMPTY;
    let stop: (() => void) | undefined;
    let job: { controller: AbortController; settled: Promise<void> } | undefined;
    let changedDuringRead = false;

    function publish(next: Snapshot) {
        snapshot = next;
        for (const listener of listeners) listener();
    }

    async function execute(actionId: KeptAction, args: unknown, signal?: AbortSignal): Promise<ActionExecuteResult> {
        if (!account.isCurrent() || signal?.aborted) return keptAreaFailure('widget_area_scope_retired');
        try {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            if (!account.isCurrent() || signal?.aborted) return keptAreaFailure('widget_area_scope_retired');
            return await createDefaultActionExecutor({ widgetAreaIsCurrent: account.isCurrent }).execute(actionId, args, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: account.scope.serverId, expectedAccountId: account.scope.accountId, signal,
            });
        } catch (error) {
            return projectWidgetAreaReadExceptionV1(error);
        }
    }

    function read(): Promise<void> {
        if (job) return job.settled;
        if (!account.isCurrent() || listeners.size === 0) return Promise.resolve();
        const controller = new AbortController();
        const settled = execute('widgets.item.list', { surface }, controller.signal).then(result => {
            if (controller.signal.aborted || !account.isCurrent()) return;
            if (!result.ok) {
                const entries = WidgetAreaReadFailureDetailsV1Schema.safeParse(result.details).success ? snapshot.entries : EMPTY.entries;
                publish({ ...snapshot, entries, settled: true, loading: false, failure: result });
                return;
            }
            const layout = WidgetSurfaceReadV1Schema.safeParse(result.result);
            if (!layout.success) {
                publish({ ...snapshot, settled: true, loading: false, failure: keptAreaFailure('invalid_widget_area_result') });
                return;
            }
            const next = readKeptPageEntriesV1({ surface, items: layout.data.items ?? [] });
            const previous = new Map(snapshot.entries.map(entry => [entry.id, entry]));
            const entries = next.map(entry => {
                const held = previous.get(entry.id);
                return held && sameStrictJsonValue(held, entry) ? held : entry;
            });
            const sessions = new Set(entries.map(entry => entry.sessionId));
            const deletedSessions = [...snapshot.deletedSessions].filter(id => sessions.has(id));
            publish({ ...snapshot,
                deletedSessions: deletedSessions.length === snapshot.deletedSessions.size ? snapshot.deletedSessions : new Set(deletedSessions),
                entries: entries.length === snapshot.entries.length && entries.every((entry, index) => entry === snapshot.entries[index])
                    ? snapshot.entries : entries,
                settled: true, loading: false, failure: null,
            });
        }).finally(() => {
            if (job?.controller !== controller) return;
            job = undefined;
            if (changedDuringRead) {
                changedDuringRead = false;
                void read();
            }
        });
        job = { controller, settled };
        if (!snapshot.loading) publish({ ...snapshot, loading: true, failure: null });
        return settled;
    }

    function refresh(): Promise<void> {
        if (job) {
            changedDuringRead = true;
            return job.settled.then(() => job?.settled);
        }
        return read();
    }

    function release() {
        stop?.();
        stop = undefined;
        job?.controller.abort();
        job = undefined;
        changedDuringRead = false;
        if (snapshot.loading) publish({ ...snapshot, loading: false });
    }

    return {
        account,
        surface,
        execute,
        whenRead: () => job?.settled ?? Promise.resolve(),
        refresh,
        getSnapshot: () => account.isCurrent() ? snapshot : EMPTY,
        subscribe(listener: () => void) {
            listeners.add(listener);
            if (listeners.size === 1 && account.isCurrent()) {
                const unsubscribe = subscribeHomeAccountChange(event => {
                    if (!account.isCurrent()) return;
                    const history = event.sessionRecordHistory;
                    if (history) {
                        if (history.accountId === account.scope.accountId && history.change.kind === 'deleted') {
                            const { sessionId } = history.change;
                            if (!snapshot.deletedSessions.has(sessionId)
                                && (job || snapshot.entries.some(entry => entry.sessionId === sessionId))) {
                                publish({ ...snapshot, deletedSessions: new Set([...snapshot.deletedSessions, sessionId]) });
                            }
                        }
                        return;
                    }
                    if (isArtifactWakeAwaitingClassifiedFeed(event)) return;
                    if (event.changeKinds && !event.changeKinds.includes('artifact')) return;
                    if (event.entityIds?.length && !event.entityIds.includes(artifactId)) return;
                    void refresh();
                }, {
                    serverIds: [surface.serverId], artifactKinds: [WIDGET_SURFACE_ARTIFACT_KIND_V1],
                    sessionRecordHistory: true, reconnect: { readNotCurrent: () => snapshot.failure !== null },
                });
                const retirement = account.onRetire(() => { release(); publish(EMPTY); });
                stop = () => { unsubscribe(); retirement.dispose(); };
                void read();
            }
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) release();
            };
        },
    };
}

type KeptPagesObservation = ReturnType<typeof createObservation>;
const observations = new WeakMap<ServerAccountScopeLifetime, KeptPagesObservation>();
const noSubscription = () => () => undefined;
const readEmpty = () => EMPTY;

export function useKeptPagesObservation(serverId: string, enabled: boolean) {
    const { resolution, binding } = useServerCredentialAccountScopeBinding(enabled ? serverId : null);
    const account = binding ? readServerAccountScopeOwnerLifetime(binding)
        : !enabled || resolution.kind === 'resolving' ? readCurrentServerCredentialAccountScopeLifetime(serverId) : null;
    let observation = account ? observations.get(account) : undefined;
    if (!observation && account && binding?.isCurrent()) {
        observation = createObservation(account, buildKeptPagesSurfaceV1(account.scope));
        observations.set(account, observation);
    }
    return { observation, binding, resolution };
}

export function useKeptLayoutSnapshot(observation: KeptPagesObservation | undefined, enabled: boolean) {
    return React.useSyncExternalStore(enabled && observation ? observation.subscribe : noSubscription,
        observation?.getSnapshot ?? readEmpty, observation?.getSnapshot ?? readEmpty);
}
