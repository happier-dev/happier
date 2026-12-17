import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import {
    AutomationDefinitionDetailSchema,
    AutomationDefinitionListItemSchema,
    AutomationV3RunListItemSchema,
} from '@happier-dev/protocol/automations/automationApiV3';
import {
    AutomationTriggerIdSchema} from '@happier-dev/protocol/automations/automationTriggerIdentity';

import {
    createAutomationDefinitionFromDetail,
    createAutomationDefinitionSummary,
    markAutomationDefinitionContentUnavailable,
} from '@/sync/domains/automations/automationDefinitionProjection';
import type {
    AutomationDefinition,
    AutomationDefinitionRun,
} from '@/sync/domains/automations/automationTypes';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { createAutomationRunFixture, createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { applyWorkflowTriggerSnapshotReceipt, createAutomationsDomain, createWorkflowTriggerChangeSelector, createWorkflowTriggerSetSelector } from './automations';
import { WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import {
    createWorkflowRunsDomain,
    resolveAutomationRunProjections,
    workflowRunRowFromAutomationRun,
    workflowRunRowFromSummary,
} from './workflowRuns';

type State = ReturnType<typeof createAutomationsDomain> & ReturnType<typeof createWorkflowRunsDomain>
    & { profileScope: { serverId: string; accountId: string } };

const profileScope = { serverId: 'trigger-home', accountId: 'trigger-owner' };

type PaginatedRunsState = State;

function traversalToken(token: number | null): number {
    expect(token).not.toBeNull();
    return token!;
}

const eventDefinitionSummary = AutomationDefinitionListItemSchema.parse({
    id: 'event-1',
    name: 'Repository updates',
    description: null,
    enabled: true,
    triggers: [{
        id: 'event-trigger-1',
        revision: 1,
        enabled: true,
        createdAt: 1,
        updatedAt: 2,
        kind: 'pluginEvent',
        eventRef: { pluginId: 'happier.scm.github', localId: 'repository-event-v1' },
        sourceSelectorId: '11111111-1111-4111-8111-111111111111',
        sourceContractVersion: 1,
        observation: {
            kind: 'checkpointedPull',
            watcher: {
                machineId: 'machine-1',
                machineInstallationId: 'installation-1',
                pluginId: 'happier.scm.github',
                materializationId: 'materialization-1',
            },
        },
        sourceStatus: null,
        sourceCatalogStatus: null,
    }],
    targetType: 'existingSession',
    existingSessionId: 'session-1',
    templateVersion: 3,
    lastRunAt: null,
    createdAt: 1,
    updatedAt: 2,
    assignments: [],
});

const eventDefinitionDetail = AutomationDefinitionDetailSchema.parse({
    ...eventDefinitionSummary,
    triggers: eventDefinitionSummary.triggers.map((trigger) => ({
        ...trigger,
        triggerDefinitionEnvelope: '{"t":"plain","v":{}}',
    })),
    executionRecipe: {
        v: 1 as const,
        templateVersion: 3,
        template: { t: 'plain' as const, v: { v: 1, prompt: 'Review {{input}}' } },
        triggerEvidence: null,
        target: { kind: 'existingSession' as const, sessionId: 'session-1' },
    },
});

describe('automation store publication', () => {
    it('removes a Library cleanup row when its saved source becomes available and rejects Session receipts', () => {
        const query = 'account_source_unavailable';
        const gone: WorkflowTriggerSetV1 = { automationId: 'retained', revision: 1,
            enabled: true, health: 'source_unavailable', triggers: [] };
        const workflow = '11111111-1111-4111-8111-111111111111';
        const restored: WorkflowTriggerSetV1 = { ...gone, revision: 2, health: 'available',
            target: { kind: 'workflow', ref: workflow } };
        expect(applyWorkflowTriggerSnapshotReceipt([gone], query, restored)).toEqual([]);
        expect(applyWorkflowTriggerSnapshotReceipt([], query, { ...gone, scopeSessionId: 'session-one' })).toBeNull();
        expect(applyWorkflowTriggerSnapshotReceipt([], query, { ...gone,
            legacy: { editable: false, reason: 'created_in_0_2' } })).toBeNull();
        expect(applyWorkflowTriggerSnapshotReceipt([], query, gone)).toEqual([gone]);
        const h = createHarness();
        h.get().applyWorkflowTriggerSetPage({ queryKey: query, sets: [gone] });
        h.get().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: {
            ...gone, automationId: 'inline-unavailable',
        } });
        expect(h.get().workflowTriggerSetIdsByQuery[query]).toEqual([gone.automationId]);
        h.get().upsertWorkflowTriggerSet({ queryKey: `workflow:${workflow}`, set: restored });
        expect(h.get().workflowTriggerSetIdsByQuery[query]).toEqual([]);
        const select = createWorkflowTriggerChangeSelector(null, null, 'account_source_unavailable');
        const before = select(h.get());
        h.get().upsertAutomation(createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            ...eventDefinitionSummary, id: 'session-unrelated', scopeSessionId: 'session-one', workflowDefinitionId: workflow,
        })));
        h.get().upsertAutomation(createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            ...eventDefinitionSummary, id: 'inline-unrelated', scopeSessionId: null, workflowDefinitionId: null,
        })));
        expect(select(h.get())).toBe(before);
        h.get().upsertAutomation(createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            ...eventDefinitionSummary, id: gone.automationId, scopeSessionId: null, workflowDefinitionId: workflow,
        })));
        expect(select(h.get())).not.toBe(before);
    });
    it('keeps equal definition and Run refreshes quiet while retaining traversal currentness', () => {
        const store = createStore<State>()((set, get) => ({ profileScope,
            ...createWorkflowRunsDomain<State>({ set, get }), ...createAutomationsDomain<State>({ set, get }) }));
        const definition = createAutomationDefinitionSummary(eventDefinitionSummary);
        const run = createAutomationRunFixture({ id: 'run-publication', automationId: definition.id });
        store.getState().applyAutomations([definition], null);
        store.getState().setAutomationRuns(definition.id, [run], null);
        const before = store.getState();
        let notifications = 0;
        const unsubscribe = store.subscribe(() => notifications++);
        store.getState().applyAutomations([structuredClone(definition)], null);
        store.getState().upsertAutomation(structuredClone(definition));
        store.getState().removeAutomation('absent');
        store.getState().setAutomationRuns(definition.id, [structuredClone(run)], null);
        store.getState().refreshAutomationRunsWindow(definition.id, [structuredClone(run)], null);
        store.getState().upsertAutomationRun(structuredClone(run));
        expect(store.getState()).toBe(before);
        expect(notifications).toBe(0);

        const firstToken = store.getState().applyAutomations([structuredClone(definition)], 'next');
        const traversal = store.getState();
        const secondToken = store.getState().applyAutomations([structuredClone(definition)], 'next');
        expect(store.getState()).toBe(traversal);
        expect(firstToken).not.toBe(secondToken);
        expect(store.getState().appendAutomations('next', firstToken!, [], null)).toBe(false);
        expect(store.getState().appendAutomations('next', secondToken!, [], null)).toBe(true);
        expect(store.getState().automations[definition.id]).toBe(before.automations[definition.id]);
        store.getState().upsertAutomation({ ...definition, updatedAt: definition.updatedAt + 1 });
        expect(store.getState().automations[definition.id]?.updatedAt).toBe(definition.updatedAt + 1);
        unsubscribe();
    });
});

function createHarness(): {
    state: State;
    get: () => State;
    set: (updater: (state: State) => State) => void;
} {
    let state = {} as State;
    const get = () => state;
    const set = (updater: (draft: State) => State) => {
        state = updater(state);
    };
    state = {
        profileScope,
        ...createWorkflowRunsDomain({ get, set } as any),
        ...createAutomationsDomain({ get, set } as any),
    };
    return { state, get, set };
}

describe('Automation attention retention', () => {
    it('does not release a Run projection still held by Account attention when its history window closes', () => {
        const h = createHarness();
        const run = createAutomationRunFixture({ id: 'pre-session', state: 'failed' });
        h.get().setAutomationRuns(run.automationId, [run], null);
        h.set((state) => ({ ...state, workflowRunListWindows: {
            automationAttention: { runIds: [run.id], nextCursor: null, loaded: true },
        } }));
        h.get().setAutomationRuns(run.automationId, [], null);
        expect(h.get().workflowRunsById[run.id]?.automation).toEqual(run);
    });
});

describe('shared workflow trigger observations', () => {
    it('reads scoped triggers and Account Habits targeting a Session as one stable, deduplicated set', () => {
        const h = createHarness();
        const base: WorkflowTriggerSetV1 = { automationId: 'scoped', revision: 1, enabled: true, health: 'available',
            scopeSessionId: 'session-a', triggers: [{ kind: 'schedule', id: AutomationTriggerIdSchema.parse('timer'), revision: 1,
                enabled: true, createdAt: 1, updatedAt: 1, nextRunAt: 1000, triggerDefinitionEnvelope: null,
                schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } }] };
        const habit: WorkflowTriggerSetV1 = { ...base, automationId: 'habit', scopeSessionId: null,
            destinations: { targetSessionIds: ['session-a'], usesOriginSession: false, unresolvedWorkflowRefs: [], leaves: [] } };
        const unrelated: WorkflowTriggerSetV1 = { ...habit, automationId: 'elsewhere',
            destinations: { ...habit.destinations!, targetSessionIds: ['session-b'] } };
        h.get().applyWorkflowTriggerSetPage({ queryKey: 'session:session-a', sets: [base] });
        h.get().applyWorkflowTriggerSetPage({ queryKey: 'account_all', sets: [base, habit, unrelated] });
        const select = createWorkflowTriggerSetSelector('session:session-a');
        const selected = select(h.get());
        expect(selected.map(value => value.automationId)).toEqual(['scoped', 'habit']);
        h.get().upsertWorkflowTriggerSet({ set: { ...unrelated, revision: 2, enabled: false } });
        expect(select(h.get())).toBe(selected);
        h.get().upsertWorkflowTriggerSet({ set: { ...habit, revision: 2, destinations: unrelated.destinations } });
        expect(select(h.get()).map(value => value.automationId)).toEqual(['scoped']);
        h.get().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: { ...habit, automationId: 'new-habit' } });
        expect(select(h.get()).map(value => value.automationId)).toEqual(['scoped', 'new-habit']);
    });
    it('does not restore a deleted trigger set from a delayed acknowledged update beyond the displayed revision', () => {
        const store = createStore<State>((set, get) => ({
            profileScope,
            ...createWorkflowRunsDomain<State>({ get, set }),
            ...createAutomationsDomain<State>({ get, set }),
        }));
        const removed: WorkflowTriggerSetV1 = { automationId: '11111111-1111-4111-8111-111111111111', revision: 10,
            enabled: true, health: 'available', triggers: [] };
        const sibling: WorkflowTriggerSetV1 = { ...removed, automationId: '22222222-2222-4222-8222-222222222222' };
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'account_inline', sets: [removed] });
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'session:other', sets: [sibling] });
        const otherIds = store.getState().workflowTriggerSetIdsByQuery['session:other'];
        store.getState().removeAutomation(removed.automationId, 11);
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'account_inline', sets: [] });
        // The revision-11 update committed before deletion, but its
        // HTTP response arrives afterwards. Delete proves the actual removed revision.
        store.getState().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: { ...removed, revision: 11, enabled: false } });
        expect(store.getState().workflowTriggerSetsById[removed.automationId]).toBeUndefined();
        expect(store.getState().workflowTriggerSetIdsByQuery.account_inline).toEqual([]);
        expect(store.getState().workflowTriggerSetsById[sibling.automationId]).toBe(sibling);
        expect(store.getState().workflowTriggerSetIdsByQuery['session:other']).toBe(otherIds);
    });
    it('admits equal-revision read enrichment, suppresses duplicate ACKs, and permits authoritative recreation', () => {
        const h = createHarness();
        const original: WorkflowTriggerSetV1 = { automationId: 'ordered-set', revision: 10,
            enabled: true, health: 'source_unavailable', triggers: [] };
        h.get().applyWorkflowTriggerSetPage({ queryKey: 'account_inline', sets: [original] });
        const enriched: WorkflowTriggerSetV1 = { ...original, health: 'available' };
        h.get().applyWorkflowTriggerSetPage({ queryKey: 'account_inline', sets: [enriched] });
        expect(h.get().workflowTriggerSetsById[original.automationId]).toBe(enriched);
        h.get().upsertWorkflowTriggerSet({ queryKey: 'workflow:obsolete', set: original });
        expect(h.get().workflowTriggerSetsById[original.automationId]).toBe(enriched);
        expect(h.get().workflowTriggerSetIdsByQuery['workflow:obsolete']).toBeUndefined();
        h.get().removeAutomation(original.automationId, 9);
        expect(h.get().workflowTriggerSetsById[original.automationId]).toBe(enriched);
        h.get().removeAutomation(original.automationId, 11);
        h.get().applyWorkflowTriggerSetPage({ queryKey: 'account_inline', sets: [{ ...original, revision: 1 }] });
        const recreated = h.get().workflowTriggerSetsById[original.automationId];
        expect(recreated?.revision).toBe(1);
        h.get().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: { ...original, revision: 11 } });
        expect(h.get().workflowTriggerSetsById[original.automationId]).toBe(recreated);
        h.get().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: { ...enriched, revision: 12 } });
        expect(h.get().workflowTriggerSetsById[original.automationId]?.revision).toBe(12);
        h.get().resetWorkflowTriggerSets();
        h.set((state) => ({ ...state, profileScope: { ...profileScope, accountId: 'new-owner' } }));
        h.get().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: { ...original, revision: 1 } });
        expect(h.get().workflowTriggerSetsById[original.automationId]?.revision).toBe(1);
    });
    it('invalidates a managed target for its Session-scoped rule and unknown rows only', () => {
        const h = createHarness();
        const target = { homeId: 'home-one', managedId: 'managed-one' };
        const select = createWorkflowTriggerChangeSelector(null, null, 'account_inline', target);
        const before = select(h.get());
        h.get().upsertAutomation(createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            ...eventDefinitionSummary, id: 'unrelated', managedTarget: null,
        })));
        expect(select(h.get())).toBe(before);
        const relevant = createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            ...eventDefinitionSummary, id: 'managed', scopeSessionId: 'source-session', managedTarget: target,
        }));
        h.get().upsertAutomation(relevant);
        expect(select(h.get())).not.toBe(before);
        const current = select(h.get());
        h.get().upsertAutomation(createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            ...eventDefinitionSummary, id: 'unknown', scopeSessionId: 'other-session',
        })));
        expect(select(h.get())).not.toBe(current);
    });

    it('keeps a matching opened managed query quiet for late predecessor summaries but wakes it on removal', () => {
        const h = createHarness();
        const target = { homeId: 'home-one', managedId: 'managed-one' };
        const row = createAutomationDefinitionSummary(eventDefinitionSummary);
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: row.id, revision: row.templateVersion, enabled: row.enabled,
            health: 'available', triggers: eventDefinitionDetail.triggers });
        h.get().applyWorkflowTriggerSetPage({ queryKey: `managed:${JSON.stringify([target.homeId, target.managedId])}`, sets: [set] });
        const select = createWorkflowTriggerChangeSelector(null, null, 'account_inline', target);
        const before = select(h.get());
        h.get().applyAutomations([row], null);
        expect(select(h.get())).toBe(before);
        h.get().removeAutomation(row.id);
        expect(select(h.get())).not.toBe(before);
    });

    it('invalidates only the requested workflow rather than Account inline triggers', () => {
        const h = createHarness();
        const workflowDefinitionId = '00000000-0000-4000-8000-000000000001';
        const saved = createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            ...eventDefinitionSummary, id: 'saved-trigger', scopeSessionId: null, workflowDefinitionId,
        }));
        h.get().upsertAutomation(saved);
        const select = createWorkflowTriggerChangeSelector(null, workflowDefinitionId);
        const before = select(h.get());
        h.get().upsertAutomation(createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            ...eventDefinitionSummary, id: 'inline-trigger', scopeSessionId: null, workflowDefinitionId: null,
        })));
        expect(select(h.get())).toBe(before);
        h.get().upsertAutomation({ ...saved, lastRunAt: 10, updatedAt: saved.updatedAt + 1 });
        const changed = select(h.get());
        expect(changed).not.toBe(before);
        h.get().removeAutomation(saved.id);
        expect(select(h.get())).not.toBe(changed);
    });
    it('invalidates public trigger progress without moving the Automation timestamp', () => {
        const h = createHarness();
        const row = createAutomationDefinitionSummary({ ...eventDefinitionSummary, scopeSessionId: 'session-progress' });
        h.get().upsertAutomation(row);
        const select = createWorkflowTriggerChangeSelector('session-progress');
        const before = select(h.get());
        const updated = { ...row, triggers: row.triggers.map(trigger => ({ ...trigger, updatedAt: trigger.updatedAt + 1 })) };
        h.get().upsertAutomation(updated);
        const after = select(h.get());
        expect(after).not.toBe(before);
        h.get().upsertAutomation(structuredClone(updated));
        expect(select(h.get())).toBe(after);
    });

    it('reads no Account Automation rows from mounted exact queries after a one-row update', () => {
        const h = createHarness();
        const routedIds = new Set<string>();
        const rows = Array.from({ length: 128 }, (_, index) => new Proxy(createAutomationDefinitionSummary({
            ...eventDefinitionSummary, id: `automation-${index}`, scopeSessionId: `session-${index}`,
        }), {
            get(target, key, receiver) {
                if (key === 'scopeSessionId') routedIds.add(target.id);
                return Reflect.get(target, key, receiver);
            },
        }));
        h.get().applyAutomations(rows, null);
        const readers = ['session-0', 'session-1', 'session-2'].map(id => createWorkflowTriggerChangeSelector(id));
        const before = readers.map(select => select(h.get()));
        routedIds.clear();
        h.get().upsertAutomation({ ...rows[0]!, lastRunAt: 10 });
        expect([...routedIds]).toEqual(['automation-0']);
        let inventoryReads = 0;
        const current = {
            ...h.get(),
            automations: new Proxy(h.get().automations, {
                get(target, key, receiver) {
                    inventoryReads++;
                    return Reflect.get(target, key, receiver);
                },
            }),
        };
        const after = readers.map(select => select(current));
        expect(after[0]).not.toBe(before[0]);
        expect(after.slice(1)).toEqual(before.slice(1));
        expect(inventoryReads).toBe(0);

        // A scope move wakes both the reader losing the row and the one gaining it.
        h.get().upsertAutomation({ ...h.get().automations['automation-0']!, scopeSessionId: 'session-1' });
        const moved = readers.map(select => select(h.get()));
        expect(moved[0]).not.toBe(after[0]);
        expect(moved[1]).not.toBe(after[1]);
        expect(moved[2]).toBe(after[2]);
    });

    it('does not invalidate an opened query when initial Sync restates its exact trigger revisions', () => {
        const h = createHarness();
        const sessionId = 'cold-session';
        const row = createAutomationDefinitionSummary({ ...eventDefinitionSummary, scopeSessionId: sessionId });
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: row.id, revision: row.templateVersion, enabled: row.enabled,
            health: 'available', scopeSessionId: sessionId, triggers: eventDefinitionDetail.triggers });
        h.get().applyWorkflowTriggerSetPage({ queryKey: `session:${sessionId}`, sets: [set] });
        const select = createWorkflowTriggerChangeSelector(sessionId);
        const before = select(h.get());
        h.get().applyAutomations([row], null);
        expect(select(h.get())).toBe(before);
        // Trigger revisions can advance independently of the recipe revision.
        h.get().upsertAutomation({ ...row, triggers: row.triggers.map(trigger => ({ ...trigger, revision: trigger.revision + 1 })) });
        const changed = select(h.get());
        expect(changed).not.toBe(before);
        h.get().removeAutomation(row.id);
        expect(select(h.get())).not.toBe(changed);
    });
    it.each(['unqueried', 'recipe', 'trigger', 'public-trigger', 'enabled'])('invalidates initial Sync for a %s trigger snapshot', (mismatch) => {
        const h = createHarness();
        const sessionId = 'cold-session';
        const row = createAutomationDefinitionSummary({ ...eventDefinitionSummary, scopeSessionId: sessionId });
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: row.id, revision: row.templateVersion - (mismatch === 'recipe' ? 1 : 0),
            enabled: mismatch === 'enabled' ? !row.enabled : row.enabled, health: 'available', scopeSessionId: sessionId,
            triggers: eventDefinitionDetail.triggers.map(trigger => ({ ...trigger, revision: trigger.revision - (mismatch === 'trigger' ? 1 : 0),
                updatedAt: trigger.updatedAt - (mismatch === 'public-trigger' ? 1 : 0) })) });
        h.get().applyWorkflowTriggerSetPage({ queryKey: mismatch === 'unqueried' ? 'account_all' : `session:${sessionId}`, sets: [set] });
        const select = createWorkflowTriggerChangeSelector(sessionId);
        const before = select(h.get());
        h.get().applyAutomations([row], null);
        expect(select(h.get())).not.toBe(before);
    });
    it('keeps a newer write when a delayed list returns and leaves other queries untouched', () => {
        const h = createHarness();
        const set: WorkflowTriggerSetV1 = { automationId: '11111111-1111-4111-8111-111111111111', revision: 1, enabled: true, health: 'available', triggers: [] };
        h.get().applyWorkflowTriggerSetPage({ queryKey: 'session:a', sets: [set] });
        h.get().applyWorkflowTriggerSetPage({ queryKey: 'session:b', sets: [] });
        const other = h.get().workflowTriggerSetIdsByQuery['session:b'];
        const selectOther = createWorkflowTriggerSetSelector('session:b');
        const otherSelection = selectOther(h.get());
        const written = { ...set, revision: 2, enabled: false };
        h.get().upsertWorkflowTriggerSet({ queryKey: 'session:a', set: written });
        h.get().applyWorkflowTriggerSetPage({ queryKey: 'session:a', sets: [set] });
        expect(h.get().workflowTriggerSetsById[set.automationId]).toEqual(written);
        expect(h.get().workflowTriggerSetIdsByQuery['session:b']).toBe(other);
        expect(selectOther(h.get())).toBe(otherSelection);
    });

    it.each(['account_inline', 'account_all'])('keeps manual predecessor sets without restoring deleted trigger sets in %s', queryKey => {
        const h = createHarness();
        const current: WorkflowTriggerSetV1 = { automationId: 'current', revision: 1, enabled: true, health: 'available', triggers: [] };
        const legacy: WorkflowTriggerSetV1 = { ...current, automationId: 'legacy', legacy: { editable: false, reason: 'created_in_0_2', placements: [] } };
        h.get().applyWorkflowTriggerSetPage({ queryKey, sets: [current, legacy] });
        const select = createWorkflowTriggerSetSelector(queryKey);
        expect(select(h.get()).map((set) => set.automationId)).toEqual(['legacy']);
        expect(select(h.get())).toBe(select(h.get()));
        // Reviewed conversion keeps a manual Automation's steps without inventing a schedule.
        const converted: WorkflowTriggerSetV1 = { ...current, automationId: 'legacy', revision: 2,
            target: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'prompt',
                document: { text: 'Manual prompt', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } } };
        h.get().upsertWorkflowTriggerSet({ queryKey, set: converted });
        expect(select(h.get()).map((set) => set.automationId)).toEqual(['legacy']);
    });

    it('updates managed-target memberships and addressed receipts through the shared trigger owner', () => {
        const store = createStore<State>((set, get) => ({ profileScope,
            ...createWorkflowRunsDomain<State>({ get, set }), ...createAutomationsDomain<State>({ get, set }) }));
        const key = 'managed:["home-one","managed-one"]';
        const otherKey = 'managed:["home-one","managed-two"]';
        const managedSet = (managedId: string, revision: number): WorkflowTriggerSetV1 => ({
            automationId: 'managed-rule', revision, enabled: true, health: 'available', triggers: [],
            target: { kind: 'inline', definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'action', id: 'stop',
                actionId: 'machines.managed.power.set', input: { homeId: { kind: 'literal', value: 'home-one' },
                    managedId: { kind: 'literal', value: managedId }, when: { kind: 'literal', value: 'after-idle' },
                    intent: { kind: 'literal', value: 'stop' } } }] }) },
        });
        store.getState().applyWorkflowTriggerSetPage({ queryKey: key, sets: [] });
        store.getState().applyWorkflowTriggerSetPage({ queryKey: otherKey, sets: [] });
        const first = managedSet('managed-one', 1);
        store.getState().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: first });
        expect(store.getState().workflowTriggerSetIdsByQuery[key]).toEqual([first.automationId]);
        expect(store.getState().workflowTriggerSetIdsByQuery[otherKey]).toEqual([]);
        const moved = managedSet('managed-two', 2);
        expect(applyWorkflowTriggerSnapshotReceipt([first], key, moved)).toEqual([]);
        expect(applyWorkflowTriggerSnapshotReceipt([], key, moved)).toBeNull();
        store.getState().upsertWorkflowTriggerSet({ queryKey: 'account_inline', set: moved });
        expect(store.getState().workflowTriggerSetIdsByQuery[key]).toEqual([]);
        expect(store.getState().workflowTriggerSetIdsByQuery[otherKey]).toEqual([moved.automationId]);
        const unavailable: WorkflowTriggerSetV1 = { automationId: 'unknown', revision: 3, enabled: true, health: 'source_unavailable', triggers: [] };
        expect(applyWorkflowTriggerSnapshotReceipt([], key, unavailable)).toBeNull();
    });

    it('suppresses unchanged observations and retires previous target membership on current reads', () => {
        const store = createStore<State>((set, get) => ({
            profileScope,
            ...createWorkflowRunsDomain<State>({ get, set }),
            ...createAutomationsDomain<State>({ get, set }),
        }));
        const written: WorkflowTriggerSetV1 = { automationId: '11111111-1111-4111-8111-111111111111', revision: 1,
            enabled: true, health: 'available', triggers: [] };
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'account_inline', sets: [written] });
        const unrelatedQuery = 'workflow:00000000-0000-4000-8000-000000000007';
        store.getState().applyWorkflowTriggerSetPage({ queryKey: unrelatedQuery,
            sets: [{ ...written, automationId: 'unrelated-set', target: { kind: 'workflow', ref: unrelatedQuery.slice('workflow:'.length) } }] });
        const selectUnrelated = createWorkflowTriggerSetSelector(unrelatedQuery, true);
        const unrelatedSelection = selectUnrelated(store.getState());
        const unrelatedMembership = store.getState().workflowTriggerSetIdsByQuery[unrelatedQuery];
        let notifications = 0;
        const dispose = store.subscribe(() => { notifications += 1; });
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'account_inline', sets: [{ ...written }] });
        expect(notifications).toBe(0);
        store.getState().upsertWorkflowTriggerSet({ queryKey: 'workflow:00000000-0000-4000-8000-000000000005',
            set: { ...written, revision: 2, target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000005' } } });
        expect(store.getState().workflowTriggerSetIdsByQuery.account_inline).toEqual([]);
        expect(store.getState().workflowTriggerSetIdsByQuery['workflow:00000000-0000-4000-8000-000000000005']).toEqual([written.automationId]);
        const selectFirst = createWorkflowTriggerSetSelector('workflow:00000000-0000-4000-8000-000000000005', true);
        const selectSecond = createWorkflowTriggerSetSelector('workflow:00000000-0000-4000-8000-000000000006', true);
        expect(selectFirst(store.getState())).toHaveLength(1);
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'workflow:00000000-0000-4000-8000-000000000006',
            sets: [{ ...written, revision: 3, target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000006' } }] });
        expect(selectFirst(store.getState())).toEqual([]);
        expect(selectSecond(store.getState())).toMatchObject([{ automationId: written.automationId }]);
        const secondSelection = selectSecond(store.getState());
        const notificationsBeforeStaleRead = notifications;
        // A pre-retarget read cannot move the acknowledged target back to its former query.
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'workflow:00000000-0000-4000-8000-000000000005',
            sets: [{ ...written, revision: 2, target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000005' } }] });
        expect(selectFirst(store.getState())).toEqual([]);
        expect(selectSecond(store.getState())).toBe(secondSelection);
        expect(notifications).toBe(notificationsBeforeStaleRead);
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'account_inline',
            sets: [{ ...written, revision: 4, target: { kind: 'inline', definition: createWorkflowDefinitionFixture() } }] });
        expect(selectSecond(store.getState())).toEqual([]);
        expect(store.getState().workflowTriggerSetIdsByQuery.account_inline).toEqual([written.automationId]);
        // A current remote observation moves the same membership through the same owner.
        store.getState().applyWorkflowTriggerSetPage({ queryKey: 'workflow:00000000-0000-4000-8000-000000000006',
            sets: [{ ...written, revision: 5, target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000006' } }] });
        expect(store.getState().workflowTriggerSetIdsByQuery.account_inline).toEqual([]);
        expect(selectSecond(store.getState())).toMatchObject([{ automationId: written.automationId, revision: 5 }]);
        expect(selectUnrelated(store.getState())).toBe(unrelatedSelection);
        expect(store.getState().workflowTriggerSetIdsByQuery[unrelatedQuery]).toBe(unrelatedMembership);
        dispose();
    });
});

/**
 * What the reader actually sees: an Automation's ordered id window resolved
 * against the one shared map of Run bodies.
 */
function runsOf(state: State, automationId: string): AutomationDefinitionRun[] {
    return resolveAutomationRunProjections(
        state.workflowRunsById,
        state.automationRunIdsByAutomationId[automationId] ?? [],
    );
}

function automation(input: Readonly<{
    id: string;
    name?: string;
    enabled?: boolean;
    updatedAt?: number;
}>): AutomationDefinition {
    return createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
        ...eventDefinitionSummary,
        id: input.id,
        name: input.name ?? input.id,
        enabled: input.enabled ?? true,
        updatedAt: input.updatedAt ?? 1,
    }));
}

function run(input: Readonly<{
    id: string;
    automationId: string;
    /**
     * The Run's exact persisted currentness counter. Every server-side Run
     * mutation increments it, so a restated row carrying new facts must carry
     * a newer revision too.
     */
    revision?: number;
    state?: AutomationDefinitionRun['state'];
    dueAt?: number;
    updatedAt?: number;
}>): AutomationDefinitionRun {
    const occurredAt = input.dueAt ?? 1;
    return AutomationV3RunListItemSchema.parse({
        id: input.id,
        automationId: input.automationId,
        revision: input.revision ?? 1,
        triggerId: null,
        triggerRetired: false,
        state: input.state ?? 'queued',
        cause: { kind: 'manual', invokedAt: occurredAt },
        dueAt: occurredAt,
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        claimedByMachineId: null,
        leaseExpiresAt: null,
        attempt: 0,
        errorCode: null,
        producedSessionId: null,
        executionDispatchState: null,
        executionAttempt: 0,
        replyHandoffState: 'none',
        replyHandoffAttempt: 0,
        replyHandoffDueAt: null,
        createdAt: occurredAt,
        updatedAt: input.updatedAt ?? 1,
    });
}

function pluginEventRun(input: Readonly<{
    id: string;
    occurredAt: number;
    updatedAt: number;
}>): AutomationDefinitionRun {
    return AutomationV3RunListItemSchema.parse({
        ...run({
            id: input.id,
            automationId: 'event-1',
            dueAt: input.occurredAt,
            updatedAt: input.updatedAt,
        }),
        triggerId: 'event-trigger-1',
        cause: {
            kind: 'trigger',
            triggerId: 'event-trigger-1',
            triggerRevision: 1,
            triggerKind: 'pluginEvent',
            occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
            occurredAt: input.occurredAt,
            evidence: {
                eventRef: { pluginId: 'happier.scm.github', localId: 'repository-event-v1' },
                sourceSelectorId: '11111111-1111-4111-8111-111111111111',
            },
        },
    });
}

describe('createAutomationsDomain', () => {
    it('initializes with empty automation state', () => {
        const harness = createHarness();
        expect(harness.get().automations).toEqual({});
        expect(harness.get().automationDefinitionNextCursor).toBeNull();
        expect(harness.get().automationRunIdsByAutomationId).toEqual({});
        expect(harness.get().workflowRunsById).toEqual({});
    });

    it('replaces automations map when applying a snapshot', () => {
        const harness = createHarness();
        harness.get().applyAutomations([automation({ id: 'a1' }), automation({ id: 'a2' })]);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a1', 'a2']);

        harness.get().applyAutomations([automation({ id: 'a3' })]);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a3']);
    });

    it('preserves an extended Automation window while restarting its fresh continuation on refresh', () => {
        const harness = createHarness();
        let token = traversalToken(harness.get().applyAutomations([automation({ id: 'a2', updatedAt: 2 })], 'cursor-1'));

        harness.get().appendAutomations('stale-cursor', token, [automation({ id: 'a1' })], null);
        expect(Object.keys(harness.get().automations)).toEqual(['a2']);
        expect(harness.get().automationDefinitionNextCursor).toBe('cursor-1');

        harness.get().appendAutomations('cursor-1', token, [automation({ id: 'a1' })], null);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a1', 'a2']);
        expect(harness.get().automationDefinitionNextCursor).toBeNull();

        token = traversalToken(harness.get().applyAutomations([automation({ id: 'a2', name: 'refreshed', updatedAt: 3 })], 'cursor-new'));
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a1', 'a2']);
        expect(harness.get().automations.a2?.name).toBe('refreshed');
        expect(harness.get().automationDefinitionNextCursor).toBe('cursor-new');

        // The fresh cursor may replay an already-retained row before it
        // reaches definitions inserted while this client was offline. The
        // identity-keyed merge keeps the old tail without duplicating it.
        harness.get().appendAutomations('cursor-new', token, [
            automation({ id: 'a1', updatedAt: 2 }),
            automation({ id: 'a-new', updatedAt: 25 }),
        ], null);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a-new', 'a1', 'a2']);
        expect(harness.get().automationDefinitionNextCursor).toBeNull();

        // A complete refreshed first page is the whole current catalog and
        // may therefore retire predecessor tail rows authoritatively.
        harness.get().applyAutomations([automation({ id: 'a2', updatedAt: 4 })], null);
        expect(Object.keys(harness.get().automations)).toEqual(['a2']);
        expect(harness.get().automationDefinitionWindowExtended).toBe(false);
    });

    it('rejects an older definition continuation when a fresh traversal reuses its cursor', () => {
        const harness = createHarness();
        const olderToken = traversalToken(harness.get().applyAutomations(
            [automation({ id: 'older-first-page' })],
            'shared-page-2',
        ));
        const freshToken = traversalToken(harness.get().applyAutomations(
            [automation({ id: 'fresh-first-page' })],
            'shared-page-2',
        ));

        expect(freshToken).not.toBe(olderToken);
        expect(harness.get().appendAutomations(
            'shared-page-2',
            olderToken,
            [automation({ id: 'older-tail' })],
            null,
        )).toBe(false);
        expect(harness.get().automations['older-tail']).toBeUndefined();
        expect(harness.get().automationDefinitionNextCursor).toBe('shared-page-2');

        expect(harness.get().appendAutomations(
            'shared-page-2',
            freshToken,
            [automation({ id: 'fresh-tail' })],
            null,
        )).toBe(true);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['fresh-first-page', 'fresh-tail']);
    });

    it('replaces an extended definition window only after a fresh traversal reaches its terminal page', () => {
        const harness = createHarness();

        let token = traversalToken(harness.get().applyAutomations([
            automation({ id: 'a1', updatedAt: 1 }),
            automation({ id: 'a2', updatedAt: 1 }),
        ], 'old-page-2'));
        harness.get().appendAutomations('old-page-2', token, [automation({ id: 'a3', updatedAt: 1 })], null);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a1', 'a2', 'a3']);
        harness.get().setAutomationRuns('a3', [run({ id: 'r3', automationId: 'a3' })], null);

        // The remote Account removed a3 while this client was offline. The
        // fresh first page keeps the last-known-good window visible while its
        // replacement snapshot is still incomplete.
        token = traversalToken(harness.get().applyAutomations([automation({ id: 'a1', updatedAt: 2 })], 'fresh-page-2'));
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a1', 'a2', 'a3']);

        harness.get().appendAutomations('fresh-page-2', token, [automation({ id: 'a2', updatedAt: 2 })], null);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['a1', 'a2']);
        expect(harness.get().automationDefinitionNextCursor).toBeNull();
        expect(harness.get().automationRunIdsByAutomationId.a3).toBeUndefined();
    });

    it('retains current private definition content across a same-version summary refresh and drops it on a revision change', () => {
        const harness = createHarness();
        const current = createAutomationDefinitionFromDetail(eventDefinitionDetail);
        harness.get().applyAutomations([current]);
        harness.get().applyAutomations([createAutomationDefinitionSummary({
            ...eventDefinitionSummary,
            name: 'Repository updates (renamed)',
        })]);

        expect(harness.get().automations['event-1']?.detail).toMatchObject({
            kind: 'available',
            value: {
                name: 'Repository updates (renamed)',
                triggers: [expect.objectContaining({
                    triggerDefinitionEnvelope: '{"t":"plain","v":{}}',
                })],
                executionRecipe: current.detail.kind === 'available'
                    ? current.detail.value.executionRecipe
                    : undefined,
            },
        });

        harness.get().applyAutomations([createAutomationDefinitionSummary({
            ...eventDefinitionSummary,
            name: 'Repository updates (changed)',
            templateVersion: 4,
        })]);

        expect(harness.get().automations['event-1']?.detail).toEqual({
            kind: 'unloaded',
            templateVersion: 4,
        });
    });

    it('refreshes the list-safe Event catalog status without creating a second detail cache', () => {
        const harness = createHarness();
        const currentCatalogStatus = {
            observedRevision: '7',
            adoptedRevision: '7',
            state: 'current' as const,
            scanStartedAt: 100,
            nextRetryAt: null,
        };
        const reconcilingCatalogStatus = {
            observedRevision: '8',
            adoptedRevision: '7',
            state: 'reconciling' as const,
            scanStartedAt: 200,
            nextRetryAt: 300,
        };
        harness.get().applyAutomations([createAutomationDefinitionFromDetail({
            ...eventDefinitionDetail,
            triggers: eventDefinitionDetail.triggers.map((trigger) => ({ ...trigger, sourceCatalogStatus: currentCatalogStatus })),
        })]);
        harness.get().applyAutomations([createAutomationDefinitionSummary({
            ...eventDefinitionSummary,
            triggers: eventDefinitionSummary.triggers.map((trigger) => ({ ...trigger, sourceCatalogStatus: reconcilingCatalogStatus })),
        })]);

        expect(harness.get().automations['event-1']).toMatchObject({
            triggers: [expect.objectContaining({ sourceCatalogStatus: reconcilingCatalogStatus })],
            detail: {
                kind: 'available',
                value: {
                    triggers: [expect.objectContaining({
                        sourceCatalogStatus: reconcilingCatalogStatus,
                        triggerDefinitionEnvelope: '{"t":"plain","v":{}}',
                    })],
                },
            },
        });
    });

    it('drops a retained direct detail when a same-revision list snapshot changes its Event source identity', () => {
        const harness = createHarness();
        harness.get().applyAutomations([createAutomationDefinitionFromDetail(eventDefinitionDetail)]);
        harness.get().applyAutomations([createAutomationDefinitionSummary({
            ...eventDefinitionSummary,
            existingSessionId: null,
            triggers: eventDefinitionSummary.triggers.map((trigger) => ({
                ...trigger,
                sourceSelectorId: '22222222-2222-4222-8222-222222222222',
            })),
        })]);

        expect(harness.get().automations['event-1']?.detail).toEqual({
            kind: 'unloaded',
            templateVersion: 3,
        });
        expect(harness.get().automations['event-1']?.linkedExistingSessionId).toBeNull();
    });

    it('does not keep a fail-closed content marker when a same-revision list snapshot changes its Event source identity', () => {
        const harness = createHarness();
        harness.get().applyAutomations([
            markAutomationDefinitionContentUnavailable(
                createAutomationDefinitionSummary(eventDefinitionSummary),
            ),
        ]);
        harness.get().applyAutomations([createAutomationDefinitionSummary({
            ...eventDefinitionSummary,
            triggers: eventDefinitionSummary.triggers.map((trigger) => ({
                ...trigger,
                sourceSelectorId: '22222222-2222-4222-8222-222222222222',
            })),
        })]);

        expect(harness.get().automations['event-1']?.detail).toEqual({
            kind: 'unloaded',
            templateVersion: 3,
        });
    });

    it('upserts and removes automations', () => {
        const harness = createHarness();
        harness.get().upsertAutomation(automation({ id: 'a1', name: 'Nightly' }));
        expect(harness.get().automations.a1?.name).toBe('Nightly');

        harness.get().upsertAutomation(automation({ id: 'a1', name: 'Hourly', updatedAt: 2 }));
        expect(harness.get().automations.a1?.name).toBe('Hourly');

        harness.get().removeAutomation('a1');
        expect(harness.get().automations.a1).toBeUndefined();
    });

    it('tracks runs per automation and keeps newest first', () => {
        const harness = createHarness();
        harness.get().setAutomationRuns('a1', [
            run({ id: 'r1', automationId: 'a1', dueAt: 10 }),
            run({ id: 'r2', automationId: 'a1', dueAt: 20 }),
        ], null);

        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id)).toEqual(['r2', 'r1']);

        harness.get().upsertAutomationRun(
            run({ id: 'r3', automationId: 'a1', dueAt: 30, state: 'running' }),
        );
        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id)).toEqual(['r3', 'r2', 'r1']);

        harness.get().upsertAutomationRun(
            run({ id: 'r2', automationId: 'a1', revision: 2, dueAt: 40, state: 'succeeded' }),
        );
        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id)).toEqual(['r2', 'r3', 'r1']);
        expect(runsOf(harness.get(), 'a1')[0]?.state).toBe('succeeded');
    });

    it('keeps the committed body when an update restates a Run at its current revision', () => {
        const harness = createHarness();
        const committed = run({ id: 'r1', automationId: 'a1', revision: 3, state: 'running', dueAt: 10 });
        harness.get().setAutomationRuns('a1', [committed], null);

        // The server increments `revision` on every Run mutation, so a row at
        // the same revision is the same committed state restated. Keeping the
        // stored body is what stops an idle refresh from invalidating every
        // subscriber of an unchanged history.
        harness.get().upsertAutomationRun(run({ id: 'r1', automationId: 'a1', revision: 3, state: 'running', dueAt: 10 }));

        expect(harness.get().workflowRunsById.r1?.automation).toBe(committed);
    });

    it('refuses a delayed page that restates an older revision of a Run', () => {
        const harness = createHarness();
        const current = run({ id: 'r1', automationId: 'a1', revision: 5, state: 'succeeded', dueAt: 10 });
        harness.get().setAutomationRuns('a1', [current], null);

        harness.get().setAutomationRuns('a1', [
            run({ id: 'r1', automationId: 'a1', revision: 4, state: 'running', dueAt: 10 }),
        ], null);

        expect(runsOf(harness.get(), 'a1')[0]?.state).toBe('succeeded');
    });

    it('resolves an Automation Run and an exact Run read from one shared body', () => {
        const harness = createHarness();
        harness.get().setAutomationRuns('a1', [
            run({ id: 'r1', automationId: 'a1', revision: 1, state: 'running', dueAt: 10 }),
        ], null);

        // An exact read arriving with no Automation context still lands on the
        // row the Automation list is rendering, so the two cannot diverge.
        harness.get().upsertWorkflowRuns([
            workflowRunRowFromAutomationRun(run({ id: 'r1', automationId: 'a1', revision: 2, state: 'succeeded', dueAt: 10, updatedAt: 2 })),
        ]);

        expect(runsOf(harness.get(), 'a1')[0]).toBe(harness.get().workflowRunsById.r1?.automation);
        expect(runsOf(harness.get(), 'a1')[0]?.state).toBe('succeeded');
    });

    it('retires Automation membership without evicting an exact Run body', () => {
        const harness = createHarness();
        harness.get().applyAutomations([automation({ id: 'a1' })], null);
        harness.get().setAutomationRuns('a1', [run({ id: 'r1', automationId: 'a1' })], null);
        harness.get().upsertWorkflowRuns([
            workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'r1' })),
        ]);
        expect(harness.get().workflowRunsById.r1).toBeDefined();

        harness.get().removeAutomation('a1');

        expect(harness.get().automationRunIdsByAutomationId.a1).toBeUndefined();
        expect(harness.get().workflowRunsById.r1).toBeDefined();
    });

    it('orders Event runs by their safe occurrence time instead of incidental update churn', () => {
        const harness = createHarness();
        harness.get().setAutomationRuns('event-1', [
            pluginEventRun({ id: 'older-occurrence', occurredAt: 100, updatedAt: 10_000 }),
            pluginEventRun({ id: 'newer-occurrence', occurredAt: 200, updatedAt: 1 }),
        ], null);

        expect(runsOf(harness.get(), 'event-1').map((entry) => entry.id)).toEqual([
            'newer-occurrence',
            'older-occurrence',
        ]);
    });

    it('continues only the current opaque run-history cursor and deduplicates an overlapping page', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;
        const token = traversalToken(domain.setAutomationRuns('a1', [
            run({ id: 'r3', automationId: 'a1', dueAt: 30, state: 'running' }),
            run({ id: 'r2', automationId: 'a1', dueAt: 20 }),
        ], 'cursor-1'));

        domain.appendAutomationRuns('a1', 'stale-cursor', token, [
            run({ id: 'r1', automationId: 'a1', dueAt: 10 }),
        ], 'cursor-2');
        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id)).toEqual(['r3', 'r2']);
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1).toBe('cursor-1');

        domain.appendAutomationRuns('a1', 'cursor-1', token, [
            run({ id: 'r2', automationId: 'a1', dueAt: 20, state: 'succeeded', updatedAt: 2 }),
            run({ id: 'r1', automationId: 'a1', dueAt: 10 }),
        ], null);

        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id)).toEqual(['r3', 'r2', 'r1']);
        expect(runsOf(harness.get(), 'a1')[1]?.state).toBe('succeeded');
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1).toBeNull();
    });

    it('rejects an older Run continuation when a fresh traversal reuses its cursor', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;
        const olderToken = traversalToken(domain.setAutomationRuns(
            'a1',
            [run({ id: 'older-first-page', automationId: 'a1', dueAt: 20 })],
            'shared-page-2',
        ));
        const freshToken = traversalToken(domain.setAutomationRuns(
            'a1',
            [run({ id: 'fresh-first-page', automationId: 'a1', dueAt: 20 })],
            'shared-page-2',
        ));

        expect(freshToken).not.toBe(olderToken);
        expect(domain.appendAutomationRuns(
            'a1',
            'shared-page-2',
            olderToken,
            [run({ id: 'older-tail', automationId: 'a1', dueAt: 10 })],
            null,
        )).toBe(false);
        expect(runsOf(harness.get(), 'a1').some((entry) => entry.id === 'older-tail')).toBe(false);
        expect(harness.get().automationRunNextCursorByAutomationId.a1).toBe('shared-page-2');

        expect(domain.appendAutomationRuns(
            'a1',
            'shared-page-2',
            freshToken,
            [run({ id: 'fresh-tail', automationId: 'a1', dueAt: 10 })],
            null,
        )).toBe(true);
        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id))
            .toEqual(['fresh-first-page', 'fresh-tail']);
    });

    it('removes run cache when automation is removed', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;
        harness.get().upsertAutomation(automation({ id: 'a1' }));
        domain.setAutomationRuns('a1', [run({ id: 'r1', automationId: 'a1' })], 'cursor-1');

        harness.get().removeAutomation('a1');
        expect(harness.get().automationRunIdsByAutomationId.a1).toBeUndefined();
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1).toBeUndefined();
    });

    it('keeps traversing past the passive window and reports the server continuation verbatim', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;
        const max = loadSyncTuning().automationRunsMaxEntriesPerAutomation;

        const token = traversalToken(domain.setAutomationRuns(
            'a1',
            Array.from({ length: max }, (_, index) =>
                run({ id: `r${index + 1}`, automationId: 'a1', dueAt: max - index }),
            ),
            'cursor-1',
        ));
        // The page the reader explicitly asked for is older than everything
        // already retained. The passive newest-first ceiling must not decide
        // that the server ran out of history.
        domain.appendAutomationRuns(
            'a1',
            'cursor-1',
            token,
            [run({ id: 'older-1', automationId: 'a1', dueAt: 0 })],
            'cursor-2',
        );

        expect(runsOf(harness.get(), 'a1').some((entry) => entry.id === 'older-1'))
            .toBe(true);
        expect(runsOf(harness.get(), 'a1').at(-1)?.id).toBe('older-1');
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1)
            .toBe('cursor-2');
        // A server that really is exhausted still terminates the traversal.
        domain.appendAutomationRuns(
            'a1',
            'cursor-2',
            token,
            [run({ id: 'older-2', automationId: 'a1', dueAt: 0 })],
            null,
        );
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1).toBeNull();
    });

    it('does not let a single run update evict an explicitly traversed run window', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;
        const max = loadSyncTuning().automationRunsMaxEntriesPerAutomation;

        const token = traversalToken(domain.setAutomationRuns(
            'a1',
            Array.from({ length: max }, (_, index) =>
                run({ id: `r${index + 1}`, automationId: 'a1', dueAt: max - index }),
            ),
            'cursor-1',
        ));
        domain.appendAutomationRuns(
            'a1',
            'cursor-1',
            token,
            [run({ id: 'older-1', automationId: 'a1', dueAt: 0 })],
            'cursor-2',
        );
        expect(runsOf(harness.get(), 'a1')).toHaveLength(max + 1);

        harness.get().upsertAutomationRun(
            run({ id: 'r1', automationId: 'a1', dueAt: max, state: 'succeeded', updatedAt: 99 }),
        );

        expect(runsOf(harness.get(), 'a1')).toHaveLength(max + 1);
        expect(runsOf(harness.get(), 'a1').some((entry) => entry.id === 'older-1'))
            .toBe(true);
        expect(runsOf(harness.get(), 'a1')[0]?.state).toBe('succeeded');
    });

    it('keeps advancing the run cursor while fetched older pages stay inside the bounded window', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;

        const token = traversalToken(domain.setAutomationRuns(
            'a1',
            [run({ id: 'r1', automationId: 'a1', dueAt: 10 })],
            'cursor-1',
        ));
        domain.appendAutomationRuns(
            'a1',
            'cursor-1',
            token,
            [run({ id: 'older-1', automationId: 'a1', dueAt: 5 })],
            'cursor-2',
        );

        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id))
            .toEqual(['r1', 'older-1']);
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1)
            .toBe('cursor-2');
    });

    it('does not rewind an explicitly traversed run window when a background list refresh restates the newest page', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;

        // The reader opened the Automation (one server page) and then paged.
        const token = traversalToken(domain.setAutomationRuns(
            'a1',
            Array.from({ length: 20 }, (_unused, index) =>
                run({ id: `r${index + 1}`, automationId: 'a1', dueAt: 1000 - index }),
            ),
            'cursor-page-1',
        ));
        domain.appendAutomationRuns(
            'a1',
            'cursor-page-1',
            token,
            Array.from({ length: 20 }, (_unused, index) =>
                run({ id: `r${index + 21}`, automationId: 'a1', dueAt: 980 - index }),
            ),
            'cursor-page-2',
        );
        expect(runsOf(harness.get(), 'a1')).toHaveLength(40);

        // Any Automation socket update refreshes every cached run list with the
        // newest page and that page's continuation.
        domain.refreshAutomationRunsWindow(
            'a1',
            [
                run({ id: 'r-new', automationId: 'a1', dueAt: 1001 }),
                ...Array.from({ length: 19 }, (_unused, index) =>
                    run({ id: `r${index + 1}`, automationId: 'a1', dueAt: 1000 - index }),
                ),
            ],
            'cursor-page-1-refreshed',
        );

        const traversed = runsOf(harness.get(), 'a1') ?? [];
        expect(traversed).toHaveLength(41);
        expect(traversed[0]?.id).toBe('r-new');
        expect(traversed.at(-1)?.id).toBe('r40');
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1)
            .toBe('cursor-page-2');
    });

    it('replaces an extended Run history only after a fresh traversal reaches its terminal page', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;

        let token = traversalToken(domain.setAutomationRuns('a1', [
            run({ id: 'r1', automationId: 'a1', dueAt: 30 }),
            run({ id: 'r2', automationId: 'a1', dueAt: 20 }),
        ], 'old-page-2'));
        domain.appendAutomationRuns('a1', 'old-page-2', token, [
            run({ id: 'r3', automationId: 'a1', dueAt: 10 }),
        ], null);
        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id))
            .toEqual(['r1', 'r2', 'r3']);

        // Clearing history remotely removed r3. A partial fresh traversal is
        // not membership truth until its final page arrives.
        token = traversalToken(domain.setAutomationRuns('a1', [
            run({ id: 'r1', automationId: 'a1', dueAt: 30, updatedAt: 2 }),
        ], 'fresh-page-2'));
        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id))
            .toEqual(['r1', 'r2', 'r3']);

        domain.appendAutomationRuns('a1', 'fresh-page-2', token, [
            run({ id: 'r2', automationId: 'a1', dueAt: 20, updatedAt: 2 }),
        ], null);
        expect(runsOf(harness.get(), 'a1').map((entry) => entry.id))
            .toEqual(['r1', 'r2']);
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1).toBeNull();
    });

    it('keeps a socket-confirmed definition in a fresh traversal before terminal replacement', () => {
        const harness = createHarness();

        const token = traversalToken(harness.get().applyAutomations([automation({ id: 'a1', updatedAt: 1 })], 'fresh-page-2'));
        harness.get().upsertAutomation(automation({ id: 'a-socket', updatedAt: 2 }));
        harness.get().appendAutomations('fresh-page-2', token, [automation({ id: 'a2', updatedAt: 1 })], null);

        expect(Object.keys(harness.get().automations).sort()).toEqual(['a-socket', 'a1', 'a2']);
    });

    it('re-seeds a run window the reader never paged so a background refresh still delivers new Runs and the current continuation', () => {
        const harness = createHarness();
        const domain = harness.get() as PaginatedRunsState;

        domain.setAutomationRuns(
            'a1',
            Array.from({ length: 20 }, (_unused, index) =>
                run({ id: `r${index + 1}`, automationId: 'a1', dueAt: 1000 - index }),
            ),
            'cursor-page-1',
        );

        domain.refreshAutomationRunsWindow(
            'a1',
            [
                run({ id: 'r-new', automationId: 'a1', dueAt: 1001 }),
                ...Array.from({ length: 19 }, (_unused, index) =>
                    run({ id: `r${index + 1}`, automationId: 'a1', dueAt: 1000 - index }),
                ),
            ],
            'cursor-page-1-refreshed',
        );

        const seeded = runsOf(harness.get(), 'a1') ?? [];
        expect(seeded).toHaveLength(20);
        expect(seeded[0]?.id).toBe('r-new');
        expect(seeded.at(-1)?.id).toBe('r19');
        expect((harness.get() as PaginatedRunsState).automationRunNextCursorByAutomationId.a1)
            .toBe('cursor-page-1-refreshed');
    });

    it('retains only bounded newest runs per automation', () => {
        const harness = createHarness();
        const max = loadSyncTuning().automationRunsMaxEntriesPerAutomation;

        harness.get().setAutomationRuns(
            'a1',
            Array.from({ length: max + 5 }, (_, index) =>
                run({ id: `r${index + 1}`, automationId: 'a1', dueAt: index + 1 }),
            ),
            null,
        );

        expect(runsOf(harness.get(), 'a1')).toHaveLength(max);
        expect(runsOf(harness.get(), 'a1')[0]?.id).toBe(`r${max + 5}`);
        expect(runsOf(harness.get(), 'a1').at(-1)?.id).toBe('r6');
    });

    it('keeps prior identities and focused trigger revision on equal applyAutomations, and tracks complete private detail census fail-closed (W8-FIN-02)', () => {
        const harness = createHarness();
        const detailRow = createAutomationDefinitionFromDetail(eventDefinitionDetail);
        let current = true;
        const lifetime = {
            scope: profileScope,
            isCurrent: () => current,
            onRetire: () => ({ dispose: () => {} }),
        };

        // Summary-only apply must never satisfy complete private detail census.
        harness.get().applyAutomations([createAutomationDefinitionSummary(eventDefinitionSummary)], null);
        expect(harness.get().readCompleteFocusedAutomationDetails(lifetime)).toBeNull();

        // Complete private-detail apply populates the focused detail census.
        harness.get().applyAutomations([detailRow], null, { includePrivateDefinitions: true });
        const firstAutomations = harness.get().automations;
        const firstRow = firstAutomations[detailRow.id];
        const firstRevision = harness.get().selectFocusedAccountTriggerRevision(harness.get());
        expect(harness.get().readCompleteFocusedAutomationDetails(lifetime)).toEqual([eventDefinitionDetail]);

        // Equal applyAutomations keeps prior identities and does NOT bump selectFocusedAccountTriggerRevision.
        harness.get().applyAutomations([createAutomationDefinitionFromDetail(structuredClone(eventDefinitionDetail))], null, { includePrivateDefinitions: true });
        expect(harness.get().automations).toBe(firstAutomations);
        expect(harness.get().automations[detailRow.id]).toBe(firstRow);
        expect(harness.get().selectFocusedAccountTriggerRevision(harness.get())).toBe(firstRevision);
        expect(harness.get().readCompleteFocusedAutomationDetails(lifetime)).toEqual([eventDefinitionDetail]);

        // Invalidation clears the complete detail census fail-closed.
        harness.get().invalidateFocusedAccountTriggerRead();
        expect(harness.get().readCompleteFocusedAutomationDetails(lifetime)).toBeNull();

        // Multi-page private-detail traversal only publishes on terminal page (nextCursor: null).
        const token = traversalToken(harness.get().applyAutomations([detailRow], 'page-2', { includePrivateDefinitions: true }));
        expect(harness.get().readCompleteFocusedAutomationDetails(lifetime)).toBeNull();
        expect(harness.get().appendAutomations('page-2', token, [], null, { includePrivateDefinitions: true })).toBe(true);
        expect(harness.get().readCompleteFocusedAutomationDetails(lifetime)).toEqual([eventDefinitionDetail]);

        // Retired lifetime or foreign scope fails closed.
        const foreignLifetime = {
            scope: { serverId: 'other-home', accountId: 'other-owner' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        };
        expect(harness.get().readCompleteFocusedAutomationDetails(foreignLifetime)).toBeNull();
        current = false;
        expect(harness.get().readCompleteFocusedAutomationDetails(lifetime)).toBeNull();
    });

    it('immediately publishes page-1 automations with includePrivateDefinitions unless deferIntermediatePublish is set (SEC68 M2)', () => {
        const harness = createHarness();
        const page1Row = automation({ id: 'p1-private-row', updatedAt: 1 });
        const page2Row = automation({ id: 'p2-private-row', updatedAt: 2 });

        // Single-page private-detail callers (e.g. useConfiguredCheckDefinitions, socket fetchAutomations)
        // must publish page 1 immediately even when nextCursor is non-null.
        harness.get().applyAutomations([page1Row], 'cursor-2', { includePrivateDefinitions: true });
        expect(Object.keys(harness.get().automations)).toEqual(['p1-private-row']);

        // Complete-walk callers explicitly opt into deferIntermediatePublish: true, keeping
        // state.automations stable mid-walk and publishing atomically on the terminal page.
        const token = traversalToken(harness.get().applyAutomations(
            [automation({ id: 'p1-walk', updatedAt: 3 })],
            'cursor-walk-2',
            { includePrivateDefinitions: true, deferIntermediatePublish: true },
        ));
        expect(Object.keys(harness.get().automations)).toEqual(['p1-private-row']);
        expect(harness.get().appendAutomations(
            'cursor-walk-2',
            token,
            [page2Row],
            null,
            { includePrivateDefinitions: true, deferIntermediatePublish: true },
        )).toBe(true);
        expect(Object.keys(harness.get().automations).sort()).toEqual(['p1-walk', 'p2-private-row']);
    });
});
