import { INTERNAL_TASK_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import {
    buildTaskAddressKeyV1, InternalTaskListOutputSchema, type InternalTaskListOutput, type TaskResourceAddressV1,
} from '@happier-dev/protocol/actions/internalTaskActions';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import * as React from 'react';

import { registerActivePluginAccountDataChangeWatch } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { scopedHomeActionExecutor } from './scopedHomeActionExecutor';

type TaskList = Extract<InternalTaskListOutput, { status: 'ok' }>;
/** Without readiness: it follows other Tasks too, and a change names only the Task that changed. */
export type AccountTaskInventory = Pick<TaskList, 'scope'> & Readonly<{ todos: readonly Omit<TaskList['todos'][number], 'readiness'>[] }>;
/** After a failed read the last answer stays beside `unavailable`: a short outage must not take Tasks off the screen. */
type InventoryRead = Readonly<{ status: 'idle' | 'loading' }>
    | Readonly<{ status: 'unavailable'; inventory: AccountTaskInventory | null }>
    | Readonly<{ status: 'ready'; inventory: AccountTaskInventory }>;

// null means the change watch could not narrow the read. undefined means the inventory is current.
type Refresh = Map<string, TaskResourceAddressV1> | null;
const IDLE: InventoryRead = { status: 'idle' };
const LOADING: InventoryRead = { status: 'loading' };

function mergeRefresh(previous: Refresh | undefined, change: Refresh): Refresh {
    if (previous === null || change === null) return null;
    return new Map([...(previous ?? []), ...change]);
}

function createReader(lifetime: ServerAccountScopeLifetime) {
    const listeners = new Set<() => void>();
    /** Told what the list says, without being a reason to read it. */
    const observers = new Set<() => void>();
    const controller = new AbortController();
    const execute = scopedHomeActionExecutor(lifetime.scope);
    let snapshot: InventoryRead = LOADING;
    let pending: Refresh | undefined = null;
    let reading = false;
    let selectionUnsupported = false;

    function publish(next: InventoryRead) {
        const retained = retainDeep(snapshot, next);
        if (retained === snapshot) return;
        snapshot = retained;
        for (const listener of [...listeners, ...observers]) listener();
    }

    async function read(selection: Refresh): Promise<InternalTaskListOutput | null> {
        try {
            const answer = await execute(INTERNAL_TASK_LIST_ACTION_ID_V1,
                selection === null ? {} : { selection: { kind: 'ids', tasks: [...selection.values()] } },
                { surface: 'ui', authority: 'present_user', signal: controller.signal });
            const parsed = answer.ok ? InternalTaskListOutputSchema.safeParse(answer.result) : null;
            return parsed?.success ? parsed.data : null;
        } catch {
            return null;
        }
    }

    async function refresh() {
        if (reading) return;
        reading = true;
        try {
            while (pending !== undefined && listeners.size > 0 && !controller.signal.aborted) {
                const previous = 'inventory' in snapshot ? snapshot.inventory : null;
                // A failed read lost its change, so the next one takes the whole list.
                const selection = snapshot.status === 'ready' && !selectionUnsupported ? pending : null;
                pending = undefined;
                const result = await read(selection);
                if (controller.signal.aborted) return;
                if (selection !== null && result?.status === 'failed' && result.reason === 'task_selection_unsupported') {
                    selectionUnsupported = true;
                    pending = null;
                    continue;
                }
                // A later wake supersedes the answer. Re-read all IDs whose answers were discarded.
                if (pending !== undefined) {
                    pending = mergeRefresh(selection, pending);
                    continue;
                }
                if (result?.status !== 'ok') {
                    publish({ status: 'unavailable', inventory: previous });
                    continue;
                }
                const taskKey = (task: AccountTaskInventory['todos'][number]) =>
                    buildTaskAddressKeyV1({ ownerAccountId: task.ownerAccountId ?? result.scope.accountId, taskId: task.id });
                const updated = new Map(result.todos.map(task => [taskKey(task), task]));
                const tasks = selection === null ? updated : new Map(previous?.todos.map(task => [taskKey(task), task]));
                if (selection !== null) {
                    for (const key of selection.keys()) {
                        if (!updated.has(key)) tasks.delete(key);
                    }
                    for (const [key, task] of updated) tasks.set(key, task);
                }
                publish({ status: 'ready', inventory: { scope: result.scope, todos: [...tasks.values()] } });
            }
        } finally {
            reading = false;
        }
    }

    registerActivePluginAccountDataChangeWatch({
        pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, selection: { kind: 'internalTasks' }, lifetime,
        onInvalidated(change) {
            const tasks = change?.tasks;
            pending = mergeRefresh(pending, tasks?.length
                ? new Map(tasks.map(task => [buildTaskAddressKeyV1(task), task]))
                : null);
            // Keep the watch while closed so pushes and reconnects can mark the retained answer dirty.
            void refresh();
        },
    });
    // Joining or leaving a Team changes which Tasks this Account may read without changing any Task.
    // The watch above already re-reads after a reconnect.
    const unsubscribeTeams = subscribeHomeAccountChange(event => {
        if (event.source === 'connected'
            || (event.entityIds !== undefined && !event.entityIds.includes(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1))) return;
        pending = null;
        void refresh();
    }, { serverIds: [lifetime.scope.serverId] });
    lifetime.onRetire(() => {
        unsubscribeTeams();
        readers.delete(lifetime);
        controller.abort();
        pending = undefined;
        publish(IDLE);
    });

    return {
        getSnapshot: () => snapshot,
        retry() {
            pending = null;
            void refresh();
        },
        subscribe(listener: () => void) {
            listeners.add(listener);
            if (snapshot.status === 'unavailable' && !reading) pending = null;
            void refresh();
            return () => { listeners.delete(listener); };
        },
        observe(listener: () => void) {
            observers.add(listener);
            return () => { observers.delete(listener); };
        },
    };
}

const readers = new WeakMap<ServerAccountScopeLifetime, ReturnType<typeof createReader>>();

/** Somebody pressed Retry beside a list that couldn't be read. */
export function retryAccountTaskInventory(binding: ServerAccountScopeLifetime): void {
    readers.get(readServerAccountScopeOwnerLifetime(binding))?.retry();
}

export function useAccountTaskInventory(binding: ServerAccountScopeLifetime | null): InventoryRead {
    return useInventoryRead(binding, 'subscribe');
}

/** The list as another surface has read it, for a place that names a Task in passing: it never asks the Home itself. */
export function useHeldAccountTaskInventory(binding: ServerAccountScopeLifetime | null): AccountTaskInventory | null {
    const read = useInventoryRead(binding, 'observe');
    return 'inventory' in read ? read.inventory : null;
}

function useInventoryRead(binding: ServerAccountScopeLifetime | null, join: 'subscribe' | 'observe'): InventoryRead {
    const lifetime = binding && readServerAccountScopeOwnerLifetime(binding);
    const subscribe = React.useCallback((listener: () => void) => {
        if (!lifetime?.isCurrent()) return () => {};
        let reader = readers.get(lifetime);
        if (!reader) {
            reader = createReader(lifetime);
            readers.set(lifetime, reader);
        }
        return reader[join](listener);
    }, [join, lifetime]);
    const getSnapshot = React.useCallback(() =>
        lifetime?.isCurrent() ? readers.get(lifetime)?.getSnapshot() ?? LOADING : IDLE, [lifetime]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
