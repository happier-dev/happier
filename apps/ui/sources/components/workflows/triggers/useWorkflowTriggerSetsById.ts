import * as React from 'react';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime, useStorage } from '@/sync/domains/state/storage';
import { EMPTY_STORAGE_SCOPE, type StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readAutomationDefinitionDisplaysByIds } from '@/sync/engine/automations/syncAutomations';
import { AutomationApiError } from '@/sync/api/automations/apiAutomations';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { describeAccountWorkflowLibraryRecord } from '../library/workflowLibraryCollection';
import { useWorkflowTriggerSets } from './useWorkflowTriggerSets';

type WorkflowLabelReader = {
    ids: ReadonlySet<string>;
    demanded: boolean;
    notify: () => void;
};

type WorkflowLabelBatch = { controller: AbortController; pending: number };

type WorkflowLabelRead = {
    readers: Set<WorkflowLabelReader>;
    label: string | null | undefined;
    // Undefined needs a read, null is settled, and a batch owns a pending answer.
    pending: WorkflowLabelBatch | null | undefined;
};

const NO_LABELS: ReadonlyMap<string, string> = new Map();
const NO_LABEL_IDS: ReadonlySet<string> = new Set();
const NO_HELD_SETS: ReadonlyMap<string, WorkflowTriggerSetV1> = new Map();
const ACCOUNT_ALL = { scope: 'account_all' } as const;

/**
 * The opened trigger sets this Account holds for these ids, keyed by automationId. While ids are demanded it
 * requests the Account's existing `account_all` trigger read (the Library's query, shared and settled once per
 * Account), so a surface opened first still names its Workflows; an id that read does not return stays absent.
 */
export function useHeldWorkflowTriggerSets(automationIds: readonly string[], lifetime: ServerAccountScopeLifetime | null | undefined,
    demanded = true): ReadonlyMap<string, WorkflowTriggerSetV1> {
    const idsKey = lifetime ? [...new Set(automationIds)].sort().join('\n') : '';
    const ids = React.useMemo(() => idsKey ? idsKey.split('\n') : [], [idsKey]);
    const { sets, focused } = useWorkflowTriggerSets(idsKey && demanded ? ACCOUNT_ALL : null, lifetime ?? null, { demanded: Boolean(idsKey) && demanded });
    const scope = React.useMemo<StorageSubscriptionScope>(() => focused && ids.length > 0
        ? { profileScope: true, workflowTriggerSetsById: ids } : EMPTY_STORAGE_SCOPE, [focused, ids]);
    const selector = React.useMemo(() => {
        let previous = NO_HELD_SETS;
        return (state: StorageState): ReadonlyMap<string, WorkflowTriggerSetV1> => {
            if (!focused || ids.length === 0 || !lifetime || !state.profileScope || !areServerAccountScopesEqual(state.profileScope, lifetime.scope)) {
                return previous = NO_HELD_SETS;
            }
            const held = ids.flatMap(id => state.workflowTriggerSetsById[id] ? [[id, state.workflowTriggerSetsById[id]!] as const] : []);
            if (held.length === previous.size && held.every(([id, set]) => previous.get(id) === set)) return previous;
            return previous = held.length === 0 ? NO_HELD_SETS : new Map(held);
        };
    }, [focused, ids, lifetime]);
    const held = useStorage(selector, scope);
    return React.useMemo(() => {
        if (focused) return held;
        if (sets.length === 0) return NO_HELD_SETS;
        const requested = new Set(ids);
        const addressed = new Map(sets.filter(set => requested.has(set.automationId)).map(set => [set.automationId, set]));
        return addressed.size > 0 ? addressed : NO_HELD_SETS;
    }, [focused, held, ids, sets]);
}

function createWorkflowLabelReads(lifetime: ServerAccountScopeLifetime) {
    const reads = new Map<string, WorkflowLabelRead>();
    let stop: (() => void) | undefined;

    function hasDemand(read: WorkflowLabelRead) {
        for (const reader of read.readers) if (reader.demanded) return true;
        return false;
    }

    function cancel(read: WorkflowLabelRead) {
        const batch = read.pending;
        if (!batch) return;
        read.pending = undefined;
        // A shared batch stays alive while another member still needs its answer.
        batch.pending -= 1;
        if (batch.pending === 0) batch.controller.abort();
    }

    function start(ids: Iterable<string>) {
        const selected = [...ids].flatMap(id => {
            const read = reads.get(id);
            return read && read.pending === undefined && hasDemand(read) ? [[id, read] as const] : [];
        });
        if (selected.length === 0) return;
        const batch = { controller: new AbortController(), pending: selected.length };
        for (const [, read] of selected) read.pending = batch;
        const settle = (labels: ReadonlyMap<string, string> | undefined) => {
            if (!lifetime.isCurrent()) return;
            const changed = new Set<WorkflowLabelReader>();
            for (const [id, read] of selected) {
                if (read.pending !== batch) continue;
                read.pending = null;
                // A failed refresh has no new answer. Keep the last settled label until a read settles it.
                if (labels === undefined) continue;
                const label = labels.get(id) ?? null;
                if (label === read.label) continue;
                read.label = label;
                for (const reader of read.readers) changed.add(reader);
            }
            for (const reader of changed) reader.notify();
        };
        void readAutomationDefinitionDisplaysByIds(selected.map(([id]) => id), { signal: batch.controller.signal, accountLifetime: lifetime })
            .then(result => settle(new Map(result
                .filter(row => row.displayName !== row.automationId)
                .map(row => [row.automationId, row.displayName]))), error => settle(
                    error instanceof AutomationApiError && (error.status === 401 || error.status === 403)
                        ? NO_LABELS : undefined));
    }

    function observeHome() {
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)) return;
            // A planner-proven exact scope can accompany unrelated rows on the same feed page.
            // Trigger-source-only changes do not affect the saved Workflow name projection.
            if (event.workflowDefinitionsAffect === false) return;
            const ids = event.workflowDefinitionAutomationIds ?? [...reads.keys()];
            for (const id of ids) {
                const read = reads.get(id);
                if (!read) continue;
                cancel(read);
                read.pending = undefined;
            }
            start(ids);
        }, { reconnect: 'refresh' });
        const retirement = lifetime.onRetire(() => {
            for (const read of reads.values()) {
                cancel(read);
                read.label = undefined;
                for (const reader of read.readers) reader.notify();
            }
            reads.clear();
            stop?.();
        });
        stop = () => { unsubscribe(); retirement.dispose(); stop = undefined; };
    }

    return {
        observe(reader: WorkflowLabelReader, ids: ReadonlySet<string>, demanded: boolean) {
            const previousIds = reader.ids;
            reader.ids = ids;
            reader.demanded = demanded;
            if (!lifetime.isCurrent()) return;
            for (const id of previousIds) {
                const read = reads.get(id);
                if (!read) continue;
                if (!ids.has(id)) read.readers.delete(reader);
                if (!hasDemand(read)) cancel(read);
                if (read.readers.size === 0) reads.delete(id);
            }
            if (ids.size > 0 && !stop) observeHome();
            let alreadySettled = false;
            for (const id of ids) {
                let read = reads.get(id);
                if (!read) {
                    read = { readers: new Set(), label: undefined, pending: undefined };
                    reads.set(id, read);
                }
                if (!read.readers.has(reader)) {
                    read.readers.add(reader);
                    alreadySettled ||= read.label !== undefined;
                }
            }
            start(ids);
            if (alreadySettled) reader.notify();
            if (reads.size === 0) stop?.();
        },
        snapshot(ids: ReadonlySet<string>) {
            const labels = new Map<string, string | null>();
            for (const id of ids) {
                const label = reads.get(id)?.label;
                if (label !== undefined) labels.set(id, label);
            }
            return labels.size > 0 ? labels : NO_LABELS;
        },
    };
}

const workflowLabelReads = new WeakMap<ServerAccountScopeLifetime, ReturnType<typeof createWorkflowLabelReads>>();

/**
 * The Run surfaces share the selected Automation summary read and its Home change subscription.
 * A hidden surface retains settled names, and only visible demand starts a read. A held opened trigger
 * set names its Workflow as the Library row does, by what it runs.
 */
export function useWorkflowInlineLabelsById(automationIds: readonly string[], options: Readonly<{
    demanded: boolean;
    accountLifetime?: ServerAccountScopeLifetime | null;
    nameOnly?: boolean;
}>): ReadonlyMap<string, string | null> {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = options.accountLifetime === undefined ? activeLifetime : options.accountLifetime;
    const idsKey = [...new Set(automationIds)].sort().join('\n');
    const ids = React.useMemo(() => new Set(idsKey ? idsKey.split('\n') : []), [idsKey]);
    const owner = React.useMemo(() => {
        if (!lifetime) return null;
        const existing = workflowLabelReads.get(lifetime);
        if (existing) return existing;
        const reads = createWorkflowLabelReads(lifetime);
        workflowLabelReads.set(lifetime, reads);
        return reads;
    }, [lifetime]);
    const [revision, notify] = React.useReducer((value: number) => value + 1, 0);
    const reader = React.useMemo<WorkflowLabelReader>(() => ({
        ids: NO_LABEL_IDS, demanded: false, notify,
    }), [owner, notify]);

    React.useEffect(() => () => owner?.observe(reader, NO_LABEL_IDS, false), [owner, reader]);
    // Retained workspace panels disconnect layout effects when hidden. Drop
    // active demand then, and keep settled names until the reader unmounts.
    React.useLayoutEffect(() => () => owner?.observe(reader, reader.ids, false), [owner, reader]);
    React.useLayoutEffect(() => {
        // Demand loss empties the Run rows upstream. Keep their settled names and
        // change observation until this surface is presented again or unmounts.
        owner?.observe(reader, options.demanded ? ids : reader.ids, options.demanded);
    }, [owner, reader, ids, options.demanded]);

    const heldSets = useHeldWorkflowTriggerSets(automationIds, lifetime, options.demanded);
    return React.useMemo(() => {
        const labels = owner?.snapshot(ids) ?? NO_LABELS;
        if (heldSets.size === 0) return labels;
        const named = new Map<string, string | null>(labels);
        for (const [id, set] of heldSets) {
            const { name, workflowName } = describeAccountWorkflowLibraryRecord(set);
            named.set(id, options.nameOnly ? workflowName : name);
        }
        return named;
    }, [owner, ids, revision, heldSets, options.nameOnly]);
}
