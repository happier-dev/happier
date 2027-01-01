import { describe, expect, it } from 'vitest';
import { AutomationTriggerIdSchema} from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WorkflowIntendedTriggerV1Schema, WorkflowTriggerAddRequestV1Schema, WorkflowTriggerUpdateRequestV1Schema, WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WorkflowDraftTriggerSnapshotV1Schema } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import type { WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { AutomationHomeViewCheckDefinitionTriggerInputSchema, type AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';

import {
    EMPTY_WORKFLOW_TRIGGER_DRAFT,
    captureWorkflowTriggerSnapshot,
    editWorkflowTriggerDraft,
    isWorkflowTriggerDraftDirty,
    projectWorkflowTriggerRows,
    projectWorkflowTriggerEvents,
    restoreWorkflowTriggerSnapshot,
    saveWorkflowTriggerDraft,
    type WorkflowTriggerDraft,
    type WorkflowTriggerDraftEdit,
    type WorkflowTriggerWriter,
} from './workflowTriggerDraft';

const PROJECT = { machineId: 'machine-1', directory: '/src/happier' } satisfies WorkflowTriggerProjectV1;

function schedule(scheduleExpr: string) {
    return { kind: 'schedule', schedule: { kind: 'cron', scheduleExpr, everyMs: null, timezone: 'Europe/Zurich' } } as const;
}

function savedTrigger(id: string, scheduleExpr: string, enabled = true) {
    return { id: AutomationTriggerIdSchema.parse(id), revision: 1, enabled, createdAt: 1, updatedAt: 1, nextRunAt: null, triggerDefinitionEnvelope: null, ...schedule(scheduleExpr) };
}

function triggerSet(revision: number, triggers: ReturnType<typeof savedTrigger>[]): WorkflowTriggerSetV1 {
    return { automationId: 'set-1', revision, enabled: true, health: 'available', project: PROJECT, triggers } as unknown as WorkflowTriggerSetV1;
}

/** The Action transport as the owner answers it: every write returns the set at its next revision. */
function recordingWriter(options: Readonly<{ failOn?: 'add' | 'update' | 'remove' }> = {}) {
    const calls: Array<[string, Record<string, unknown>]> = [];
    let revision = 7;
    const answer = (kind: 'add' | 'update' | 'remove') => async (request: object) => {
        calls.push([kind, request as Record<string, unknown>]);
        if (options.failOn === kind) throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict' });
        revision += 1;
        return { set: triggerSet(revision, []) };
    };
    const writer: WorkflowTriggerWriter = { add: answer('add'), update: answer('update'), remove: answer('remove') };
    return { writer, calls };
}

describe('workflow trigger draft', () => {
    it.each(['event first', 'schedule first'])('keeps new mixed drafts personal with %s', async order => {
        const { writer, calls } = recordingWriter();
        const edits: WorkflowTriggerDraftEdit[] = [
            { kind: 'add', clientId: 'schedule', trigger: { ...schedule('0 3 * * *'), enabled: true } },
            { kind: 'add', clientId: 'event', trigger: { kind: 'action', phase: 'after', actionIds: ['scm.commit.create'], enabled: true } },
        ];
        if (order === 'event first') edits.reverse();
        const draft = edits.reduce(editWorkflowTriggerDraft, EMPTY_WORKFLOW_TRIGGER_DRAFT);
        const environment = { serverId: `srv_${'e'.repeat(32)}`, projectSourceId: 'source', environmentId: 'environment' };
        const saved = await saveWorkflowTriggerDraft({ workflow: 'workflow-1', project: PROJECT, set: null, draft, writer,
            scheduleEnvironment: environment });
        expect(saved.kind).toBe('saved');
        expect(calls.map(([kind, payload]) => [kind, 'deploymentEnvironment' in payload])).toEqual([['add', false], ['add', false]]);
    });

    it.each([
        ['belongs to its Environment', { shareDeployTrigger: true }, true],
        ['stays personal without the page asking for it', {}, false],
    ] as const)('an after-deployment check %s', async (_name, share, attached) => {
        const { writer, calls } = recordingWriter();
        const environment = { serverId: `srv_${'e'.repeat(32)}`, projectSourceId: 'source', environmentId: 'environment' };
        const eventRef = { ...DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded };
        const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'add', clientId: 'deployed', trigger: {
            kind: 'pluginEvent', enabled: true, eventRef, sourceContractVersion: 1, displayLabel: 'Production', filter: null,
            maximumObservationAgeMs: null, sourceInstanceId: 'deployments:environment',
            sourceConfig: { v: 1, serverId: 'home', environmentId: 'environment', observingSince: 1 },
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { machineId: PROJECT.machineId,
                pluginId: eventRef.pluginId, materializationId: 'daemon-selected:happier.machine.services' } } } });
        await saveWorkflowTriggerDraft({ workflow: 'workflow-1', project: PROJECT, set: null, draft, writer,
            scheduleEnvironment: environment, ...share });
        expect(calls.map(([kind, payload]) => [kind, payload.deploymentEnvironment])).toEqual([['add', attached ? environment : undefined]]);
    });

    it.each(['personal', 'another Environment'])('preserves the caller’s sharing choice for a set that is %s', async sharing => {
        const { writer, calls } = recordingWriter();
        const environment = { serverId: `srv_${'e'.repeat(32)}`, projectSourceId: 'source', environmentId: 'environment' };
        const linked = sharing === 'personal' ? {} : { deploymentEnvironment: { ...environment, environmentId: 'another-environment' } };
        const set = { ...triggerSet(7, [savedTrigger('existing', '0 1 * * *')]), ...linked };
        const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'add', clientId: 'schedule',
            trigger: { ...schedule('0 3 * * *'), enabled: true } });
        await saveWorkflowTriggerDraft({ workflow: 'workflow-1', project: PROJECT, set, draft, writer,
            scheduleEnvironment: environment });
        expect(calls.map(([kind, payload]) => [kind, payload.deploymentEnvironment])).toEqual([
            ['add', sharing === 'personal' ? undefined : environment],
        ]);
    });

    it('retains a lifecycle habit filter through the full-editor history snapshot', () => {
        const filter = { v: 1, all: [{ op: 'eq', field: '/changedFiles', value: true }] } as const;
        const set = WorkflowTriggerSetV1Schema.parse({ ...triggerSet(7, []), triggers: [{
            id: 'changes-only', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
            kind: 'sessionLifecycle', events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' }, filter,
            triggerDefinitionEnvelope: 'stored-private-definition',
            remainingOccurrences: null, status: { state: 'waiting', runId: null },
        }] });
        const snapshot = WorkflowDraftTriggerSnapshotV1Schema.parse(captureWorkflowTriggerSnapshot(set,
            EMPTY_WORKFLOW_TRIGGER_DRAFT, (clientId, triggerId) => ({ clientId, triggerId })));
        expect(snapshot.rows[0]?.trigger).toMatchObject({ kind: 'sessionLifecycle', filter });
        expect(restoreWorkflowTriggerSnapshot(set, snapshot)).toEqual(EMPTY_WORKFLOW_TRIGGER_DRAFT);
    });

    it('keeps a Home check locator in pending Event intent', () => {
        const homeViewCheck = {
            automationId: 'home-check', triggerId: 'home-trigger',
            viewId: 'home-view', viewRevision: 1,
        };
        const trigger = AutomationHomeViewCheckDefinitionTriggerInputSchema.parse({
            kind: 'pluginEvent',
            enabled: true,
            eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
            sourceSelectorId: '00000000-0000-4000-8000-000000000001',
            sourceContractVersion: 1,
            observationTransport: { kind: 'checkpointedPull' },
            homeViewCheck,
        });
        const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'add', clientId: 'home-check', trigger });
        const intended = projectWorkflowTriggerEvents(null, draft).intendedTriggers;
        expect(intended.map(item => WorkflowIntendedTriggerV1Schema.parse(item))).toEqual([{
            kind: 'pluginEvent', eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
            observationTransport: { kind: 'checkpointedPull' }, homeViewCheck,
        }]);
    });

    it.each(['before', 'after'] as const)('projects the safe %s Action event declaration for a draft', phase => {
        const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'add', clientId: 'action',
            trigger: { kind: 'action', phase, actionIds: ['scm.commit.create'], enabled: true } });
        const projected = projectWorkflowTriggerEvents(null, draft);
        expect(projected.intendedTriggers).toEqual([{ kind: 'action', phase, actionIds: ['scm.commit.create'] }]);
        expect(projected.triggerEvents).toEqual([{ event: { kind: 'action', phase }, payloadSchema: expect.objectContaining({
            properties: expect.objectContaining({ requestId: expect.any(Object) }),
        }) }]);
    });
    const nightlyId = AutomationTriggerIdSchema.parse('nightly');
    const weeklyId = AutomationTriggerIdSchema.parse('weekly');
    it('restores independent monthly limits, including a cleared schedule and a new one', async () => {
        const workflow = '11111111-1111-4111-8111-111111111111';
        const limit = { basis: 'money_billed', unit: 'cost_usd', amount: '20',
            period: { kind: 'month', timeZoneOffsetMinutes: 30 }, response: 'pause' } as const;
        const weeklyLimit = { ...limit, amount: '40' };
        const morningLimit = { ...limit, amount: '60' };
        const set = { ...triggerSet(7, [savedTrigger(nightlyId, '0 2 * * *'), savedTrigger(weeklyId, '0 3 * * 1')]),
            context: { executionTarget: { kind: 'detached_run' as const }, workspace: { directory: PROJECT.directory },
                spendingLimits: { [nightlyId]: limit, [weeklyId]: weeklyLimit } } };
        const identify = (clientId: string, triggerId?: typeof nightlyId) => ({ clientId, triggerId });
        const saved = WorkflowDraftTriggerSnapshotV1Schema.parse(captureWorkflowTriggerSnapshot(set, EMPTY_WORKFLOW_TRIGGER_DRAFT, identify));
        expect(saved.rows.map(row => row.spendingLimit)).toEqual([limit, weeklyLimit]);
        expect(restoreWorkflowTriggerSnapshot(set, saved)).toEqual(EMPTY_WORKFLOW_TRIGGER_DRAFT);
        const equivalent = { ...saved, rows: saved.rows.map(row => row.identity.triggerId === nightlyId
            ? { ...row, spendingLimit: { ...limit, amount: '20.00' } } : row) };
        expect(restoreWorkflowTriggerSnapshot(set, equivalent)).toEqual(EMPTY_WORKFLOW_TRIGGER_DRAFT);
        expect(WorkflowDraftTriggerSnapshotV1Schema.safeParse({ ...saved, rows: [{
            ...saved.rows[0], trigger: { kind: 'action', phase: 'after', actionIds: ['scm.commit.create'], enabled: true },
        }] }).success).toBe(false);

        const cleared = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'update', triggerId: nightlyId, spendingLimit: null });
        const changingTime = editWorkflowTriggerDraft(cleared, { kind: 'update', triggerId: nightlyId, trigger: schedule('0 4 * * *') });
        const discardedTime = editWorkflowTriggerDraft(changingTime, { kind: 'discardWhen', triggerId: nightlyId, wasSchedule: true });
        const draft = editWorkflowTriggerDraft(discardedTime, { kind: 'add', clientId: 'morning',
            trigger: { ...schedule('0 8 * * *'), enabled: true }, spendingLimit: morningLimit });
        const snapshot = WorkflowDraftTriggerSnapshotV1Schema.parse(captureWorkflowTriggerSnapshot(set, draft, identify));
        const restored = restoreWorkflowTriggerSnapshot(set, snapshot);
        expect(projectWorkflowTriggerRows(set, restored).map(row => row.spendingLimit)).toEqual([null, weeklyLimit, morningLimit]);

        const { writer, calls } = recordingWriter();
        const result = await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set, draft: restored, writer: {
            ...writer,
            update: request => writer.update(WorkflowTriggerUpdateRequestV1Schema.parse(request)),
            add: (request, clientId) => writer.add(WorkflowTriggerAddRequestV1Schema.parse(request), clientId),
        } });
        expect(result.kind).toBe('saved');
        expect(calls).toEqual([
            ['update', { automationId: 'set-1', triggerId: nightlyId, expectedRevision: 7, patch: { spendingLimit: null } }],
            ['add', { workflow, project: PROJECT, trigger: { ...schedule('0 8 * * *'), enabled: true }, spendingLimit: morningLimit }],
        ]);
    });

    it('retains role and Team choices through the agent snapshot and writes them once on Save', async () => {
        const workflow = '11111111-1111-4111-8111-111111111111';
        const context = { roleOverrides: [{ roleId: 'reviewer', runsAs: { kind: 'background_run' as const, intent: 'task' as const } }], visibleTeamId: 'team-release' };
        const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'setContext', context });
        const snapshot = WorkflowDraftTriggerSnapshotV1Schema.parse(captureWorkflowTriggerSnapshot(null, draft,
            (clientId, triggerId) => ({ clientId, triggerId })));
        expect(snapshot).toMatchObject(context);
        const restored = restoreWorkflowTriggerSnapshot(null, snapshot);
        expect(restored.context).toEqual(context);
        const existing = recordingWriter();
        await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set: triggerSet(7, []), draft: restored,
            writer: { ...existing.writer, update: async request => existing.writer.update(WorkflowTriggerUpdateRequestV1Schema.parse(request)) } });
        expect(existing.calls).toEqual([['update', { automationId: 'set-1', expectedRevision: 7, patch: context }]]);
        const created = recordingWriter();
        const withAdd = editWorkflowTriggerDraft(restored, { kind: 'add', clientId: 'nightly', trigger: { ...schedule('0 2 * * *'), enabled: false } });
        await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set: null, draft: withAdd,
            writer: { ...created.writer, add: async (request, clientId) => created.writer.add(WorkflowTriggerAddRequestV1Schema.parse(request), clientId) } });
        expect(created.calls).toEqual([['add', { workflow, project: PROJECT, trigger: { ...schedule('0 2 * * *'), enabled: false }, ...context }]]);
        const saved = { ...triggerSet(8, []), context: { executionTarget: { kind: 'detached_run' as const }, workspace: { directory: PROJECT.directory }, ...context } };
        expect(restoreWorkflowTriggerSnapshot(saved, snapshot)).toEqual(EMPTY_WORKFLOW_TRIGGER_DRAFT);
        expect(restoreWorkflowTriggerSnapshot(saved, { ...snapshot, roleOverrides: [] }).context).toEqual({ roleOverrides: [] });
        expect(restoreWorkflowTriggerSnapshot(saved, { ...snapshot, visibleTeamId: null }).context).toEqual({ visibleTeamId: null });
    });
    it('carries Priority and Concurrency limit through Undo history and writes them with the set on Save', async () => {
        const workflow = '11111111-1111-4111-8111-111111111111';
        const dispatch = { priority: 'high' as const, maxActiveRuns: 2 };
        const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'setContext', context: dispatch });
        const snapshot = WorkflowDraftTriggerSnapshotV1Schema.parse(captureWorkflowTriggerSnapshot(null, draft,
            (clientId, triggerId) => ({ clientId, triggerId })));
        expect(snapshot).toMatchObject(dispatch);
        const restored = restoreWorkflowTriggerSnapshot(null, snapshot);
        expect(restored.context).toEqual(dispatch);

        const existing = recordingWriter();
        await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set: triggerSet(7, []), draft: restored,
            writer: { ...existing.writer, update: async request => existing.writer.update(WorkflowTriggerUpdateRequestV1Schema.parse(request)) } });
        expect(existing.calls).toEqual([['update', { automationId: 'set-1', expectedRevision: 7, patch: dispatch }]]);

        const created = recordingWriter();
        const withAdd = editWorkflowTriggerDraft(restored, { kind: 'add', clientId: 'nightly', trigger: { ...schedule('0 2 * * *'), enabled: true } });
        await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set: null, draft: withAdd,
            writer: { ...created.writer, add: async (request, clientId) => created.writer.add(WorkflowTriggerAddRequestV1Schema.parse(request), clientId) } });
        expect(created.calls).toEqual([['add', { workflow, project: PROJECT, trigger: { ...schedule('0 2 * * *'), enabled: true }, ...dispatch }]]);

        // A saved capped High set: the same values restore to no edit; clearing the cap sends null, Normal sends normal.
        const saved = { ...triggerSet(8, []), ...dispatch };
        expect(restoreWorkflowTriggerSnapshot(saved, snapshot)).toEqual(EMPTY_WORKFLOW_TRIGGER_DRAFT);
        expect(captureWorkflowTriggerSnapshot(saved, EMPTY_WORKFLOW_TRIGGER_DRAFT, (clientId, triggerId) => ({ clientId, triggerId })))
            .toMatchObject(dispatch);
        expect(restoreWorkflowTriggerSnapshot(saved, { ...snapshot, maxActiveRuns: null }).context).toEqual({ maxActiveRuns: null });
        expect(restoreWorkflowTriggerSnapshot(saved, { ...snapshot, priority: 'normal' }).context).toEqual({ priority: 'normal' });
        // An uncapped Normal set reads the same as one that never chose either.
        expect(restoreWorkflowTriggerSnapshot(triggerSet(8, []), { ...snapshot, priority: 'normal', maxActiveRuns: null }))
            .toEqual(EMPTY_WORKFLOW_TRIGGER_DRAFT);
    });
    it('saves which tests of a suite the triggers run with the first trigger, on a saved set and back to all', async () => {
        const workflow = '11111111-1111-4111-8111-111111111111';
        const testSelection = { kind: 'exact' as const, tests: [{ blockId: 'checkout' }] };
        const target = { kind: 'workflow', ref: workflow, testSelection } as const;
        const identify = (clientId: string, triggerId?: ReturnType<typeof AutomationTriggerIdSchema.parse>) => ({ clientId, triggerId });
        const chosen = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'setContext', context: { testSelection } });
        const snapshot = WorkflowDraftTriggerSnapshotV1Schema.parse(captureWorkflowTriggerSnapshot(null, chosen, identify));
        const restored = restoreWorkflowTriggerSnapshot(null, snapshot);
        expect(restored).toEqual(chosen);

        const created = recordingWriter();
        const nightly = { ...schedule('0 2 * * *'), enabled: true };
        const withAdds = ['nightly', 'weekly'].reduce((draft, clientId) =>
            editWorkflowTriggerDraft(draft, { kind: 'add', clientId, trigger: nightly }), restored);
        await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set: null, draft: withAdds,
            writer: { ...created.writer, add: async (request, clientId) => created.writer.add(WorkflowTriggerAddRequestV1Schema.parse(request), clientId) } });
        expect(created.calls).toEqual([['add', { target, project: PROJECT, trigger: nightly }], ['add', { workflow, project: PROJECT, trigger: nightly }]]);

        // Reopened: nothing to save, and Undo of "all" brings the choice back.
        const saved = { ...triggerSet(8, []), target };
        expect(restoreWorkflowTriggerSnapshot(saved, snapshot)).toEqual(EMPTY_WORKFLOW_TRIGGER_DRAFT);
        const all = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'setContext', context: { testSelection: { kind: 'all' } } });
        expect(restoreWorkflowTriggerSnapshot(saved, captureWorkflowTriggerSnapshot(saved, all, identify))).toEqual(all);
        const existing = recordingWriter();
        await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set: saved, draft: all,
            writer: { ...existing.writer, update: async request => existing.writer.update(WorkflowTriggerUpdateRequestV1Schema.parse(request)) } });
        expect(existing.calls).toEqual([['update', { automationId: 'set-1', expectedRevision: 8, patch: { target: { kind: 'workflow', ref: workflow } } }]]);
    });
    it('keeps implicit Runs on implicit when restoring an untouched unsaved trigger snapshot', () => {
        const snapshot = captureWorkflowTriggerSnapshot(null, EMPTY_WORKFLOW_TRIGGER_DRAFT,
            (clientId, triggerId) => ({ clientId, triggerId }));
        expect(restoreWorkflowTriggerSnapshot(null, snapshot)).toEqual(EMPTY_WORKFLOW_TRIGGER_DRAFT);
    });
    it('refuses recreation of a deleted private Event without changing the desired history snapshot', () => {
        const { schedule: _schedule, nextRunAt: _nextRunAt, ...base } = savedTrigger('event', '0 2 * * *');
        const event = { ...base, kind: 'pluginEvent', eventRef: { pluginId: 'plugin', localId: 'event' },
            sourceSelectorId: 'source', sourceContractVersion: 1, observation: { kind: 'socket', watcher: null },
            sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope: 'sealed-private' } as const;
        const set = triggerSet(7, []);
        const eventSet = WorkflowTriggerSetV1Schema.parse({ ...set, triggers: [event] });
        const snapshot = captureWorkflowTriggerSnapshot(eventSet, EMPTY_WORKFLOW_TRIGGER_DRAFT,
            (clientId, triggerId) => ({ clientId, triggerId }));
        expect(restoreWorkflowTriggerSnapshot(eventSet, snapshot).removes).toEqual([]);
        expect(() => restoreWorkflowTriggerSnapshot(set, snapshot)).toThrowError(expect.objectContaining({ code: 'workflow_trigger_restore_requires_setup' }));
        expect(snapshot.rows).toHaveLength(1);
        expect(snapshot.rows[0]?.trigger).toBeNull();
    });
    it('shows edits in place without writing: a changed trigger, a removed one gone, a new one last', () => {
        const set = triggerSet(7, [savedTrigger('nightly', '0 2 * * *'), savedTrigger('weekly', '0 9 * * 1')]);
        let draft: WorkflowTriggerDraft = EMPTY_WORKFLOW_TRIGGER_DRAFT;
        expect(isWorkflowTriggerDraftDirty(draft)).toBe(false);
        draft = editWorkflowTriggerDraft(draft, { kind: 'update', triggerId: nightlyId, trigger: schedule('0 3 * * *') });
        draft = editWorkflowTriggerDraft(draft, { kind: 'update', triggerId: nightlyId, enabled: false });
        draft = editWorkflowTriggerDraft(draft, { kind: 'remove', triggerId: weeklyId });
        draft = editWorkflowTriggerDraft(draft, { kind: 'add', clientId: 'c1', trigger: { ...schedule('0 7 * * *'), enabled: true } });

        const rows = projectWorkflowTriggerRows(set, draft);
        expect(rows.map((row) => [row.kind, row.enabled, row.schedule && row.schedule.schedule.kind !== 'once' ? row.schedule.schedule.scheduleExpr : undefined])).toEqual([
            ['saved', false, '0 3 * * *'],
            ['new', true, '0 7 * * *'],
        ]);
        expect(rows[0]).toMatchObject({ changed: true });

        // Discarding a new trigger before Save leaves nothing to write for it.
        const discarded = editWorkflowTriggerDraft(draft, { kind: 'discardAdd', clientId: 'c1' });
        expect(discarded.adds).toEqual([]);
    });

    it('writes removals, then changes, then additions, each on the revision the previous write returned', async () => {
        const set = triggerSet(7, [savedTrigger('nightly', '0 2 * * *'), savedTrigger('weekly', '0 9 * * 1')]);
        let draft: WorkflowTriggerDraft = EMPTY_WORKFLOW_TRIGGER_DRAFT;
        draft = editWorkflowTriggerDraft(draft, { kind: 'add', clientId: 'c1', trigger: { ...schedule('0 7 * * *'), enabled: true } });
        draft = editWorkflowTriggerDraft(draft, { kind: 'update', triggerId: nightlyId, enabled: false });
        draft = editWorkflowTriggerDraft(draft, { kind: 'remove', triggerId: weeklyId });
        const { writer, calls } = recordingWriter();

        const result = await saveWorkflowTriggerDraft({ workflow: 'wf-1', project: null, set, draft, writer });

        expect(result.kind).toBe('saved');
        expect(calls).toEqual([
            ['remove', { automationId: 'set-1', triggerId: 'weekly' }],
            ['update', { automationId: 'set-1', triggerId: 'nightly', expectedRevision: 8, patch: { enabled: false } }],
            // The set's own machine and folder, not the editor's: one machine per trigger set.
            ['add', { workflow: 'wf-1', project: PROJECT, trigger: { ...schedule('0 7 * * *'), enabled: true } }],
        ]);
    });

    it('keeps the authored configuration when saving an unarmed Event trigger', async () => {
        const workflow = '11111111-1111-4111-8111-111111111111';
        const configuration = {
            project: PROJECT, serverId: 'home', environmentId: 'production',
            serviceName: 'api', observationDelayMs: 300_000, windowMs: 600_000, changePercent: 20,
        };
        const diagnosis = { kind: 'role', roleId: 'regression-investigator' };
        const withInputs = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT,
            { kind: 'setContext', context: { inputs: { configuration, diagnosis } } });
        const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
        const trigger = { kind: 'pluginEvent', enabled: false, eventRef, sourceInstanceId: 'environment:production',
            sourceContractVersion: 1, sourceConfig: { v: 1, serverId: 'home', environmentId: 'production', observingSince: 1 },
            displayLabel: 'Production', filter: null, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: PROJECT.machineId, pluginId: eventRef.pluginId, materializationId: 'receipt-observer',
            } } } as const satisfies AutomationTriggerDefinitionInput;
        const draft = editWorkflowTriggerDraft(withInputs, { kind: 'add', clientId: 'regression', trigger });
        const { writer, calls } = recordingWriter();

        const saved = await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set: null, draft,
            writer: { ...writer, add: async (request, clientId) => writer.add(WorkflowTriggerAddRequestV1Schema.parse(request), clientId) } });

        expect(saved.kind).toBe('saved');
        expect(calls).toEqual([['add', { workflow, project: PROJECT, trigger,
            inputs: { configuration, diagnosis } }]]);
    });

    it('creates the set on the editor Where for a workflow without triggers', async () => {
        const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'add', clientId: 'c1', trigger: { ...schedule('0 7 * * *'), enabled: true } });
        const { writer, calls } = recordingWriter();
        await saveWorkflowTriggerDraft({ workflow: 'wf-1', project: PROJECT, set: null, draft, writer });
        expect(calls).toEqual([['add', { workflow: 'wf-1', project: PROJECT, trigger: { ...schedule('0 7 * * *'), enabled: true } }]]);
    });

    it('saves edited constants in the same update that arms a retained trigger', async () => {
        const workflow = '11111111-1111-4111-8111-111111111111';
        const set = triggerSet(7, [savedTrigger('nightly', '0 2 * * *', false)]);
        const inputs = { configuration: { serviceName: 'api' }, diagnosis: { kind: 'role', roleId: 'regression-investigator' } };
        const withInputs = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'setContext', context: { inputs } });
        const draft = editWorkflowTriggerDraft(withInputs, { kind: 'update', triggerId: nightlyId, enabled: true });
        const { writer, calls } = recordingWriter();

        const result = await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set, draft,
            writer: { ...writer, update: async request => writer.update(WorkflowTriggerUpdateRequestV1Schema.parse(request)) } });

        expect(result.kind).toBe('saved');
        expect(calls).toEqual([['update', { automationId: 'set-1', triggerId: nightlyId, expectedRevision: 7,
            patch: { enabled: true, inputs } }]]);
    });

    it.each([
        { explicitPlacement: false, context: {} },
        { explicitPlacement: true, context: { project: PROJECT } },
    ])('lets the Session owner decide Habit placement (explicit placement: $explicitPlacement)', async ({ explicitPlacement, context }) => {
        const workflow = '8b1e3b6f-4c02-4a75-9f82-c0be58bc5338';
        const trigger = { kind: 'prComment', enabled: true,
            pullRequest: { repository: 'acme/widgets', number: 7 } } as const;
        const added = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT,
            { kind: 'add', clientId: 'session-pr', trigger });
        const draft = explicitPlacement ? editWorkflowTriggerDraft(added, { kind: 'setContext', context }) : added;
        const { writer, calls } = recordingWriter();
        const lifetimeSession = { sessionId: 'lifetime-session' };
        const result = await saveWorkflowTriggerDraft({ workflow, project: PROJECT, set: null, draft, writer, lifetimeSession });
        expect(result.kind).toBe('saved');
        expect(calls).toEqual([['add', { workflow, ...context, lifetimeSession, trigger }]]);
        WorkflowTriggerAddRequestV1Schema.parse(calls[0]![1]);
    });

    it('stops captured writes when the editor lifetime changes during an acknowledged write', async () => {
        let current = true;
        const requests: unknown[] = [];
        const writer: WorkflowTriggerWriter = {
            ...recordingWriter().writer,
            add: async (request) => {
                requests.push(request);
                current = false;
                return { set: triggerSet(8, []), triggerId: AutomationTriggerIdSchema.parse('written') };
            },
        };
        let draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'add', clientId: 'first', trigger: { ...schedule('0 7 * * *'), enabled: true } });
        draft = editWorkflowTriggerDraft(draft, { kind: 'add', clientId: 'second', trigger: { ...schedule('0 8 * * *'), enabled: true } });
        const result = await saveWorkflowTriggerDraft({ workflow: 'wf-1', project: PROJECT, set: null, draft, writer, isCurrent: () => current });
        expect(requests).toHaveLength(1);
        expect(result.kind).toBe('stale');
    });

    it('keeps exactly the edits a failed write did not apply, so Try again resumes there', async () => {
        const set = triggerSet(7, [savedTrigger('nightly', '0 2 * * *'), savedTrigger('weekly', '0 9 * * 1')]);
        let draft: WorkflowTriggerDraft = EMPTY_WORKFLOW_TRIGGER_DRAFT;
        draft = editWorkflowTriggerDraft(draft, { kind: 'remove', triggerId: weeklyId });
        draft = editWorkflowTriggerDraft(draft, { kind: 'update', triggerId: nightlyId, enabled: false });
        draft = editWorkflowTriggerDraft(draft, { kind: 'add', clientId: 'c1', trigger: { ...schedule('0 7 * * *'), enabled: true } });
        const { writer } = recordingWriter({ failOn: 'update' });

        const result = await saveWorkflowTriggerDraft({ workflow: 'wf-1', project: null, set, draft, writer });

        expect(result.kind).toBe('failed');
        if (result.kind !== 'failed') return;
        expect(result.remaining.removes).toEqual([]);
        expect(result.remaining.updates).toEqual({ nightly: { enabled: false } });
        expect(result.remaining.adds.map((add) => add.clientId)).toEqual(['c1']);
        // The removal that did land is reflected in the returned set.
        expect(result.set?.revision).toBe(8);
    });

    it("writes the set's Runs on and constant inputs once for all triggers, and seeds a new set with them", async () => {
        const other = { ...PROJECT, directory: '/other' };
        let draft: WorkflowTriggerDraft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'setContext', context: { project: other } });
        draft = editWorkflowTriggerDraft(draft, { kind: 'setContext', context: { inputs: { version: '0.3' } } });
        expect(isWorkflowTriggerDraftDirty(draft)).toBe(true);

        // An existing set: one set-level update (no trigger id), before any addition.
        const existing = recordingWriter();
        await saveWorkflowTriggerDraft({ workflow: 'wf-1', project: PROJECT, set: triggerSet(7, []), draft, writer: existing.writer });
        expect(existing.calls).toEqual([['update', { automationId: 'set-1', expectedRevision: 7, patch: { project: other, inputs: { version: '0.3' } } }]]);

        // No set yet: the first trigger creates it on the chosen Runs on with the constants.
        const withAdd = editWorkflowTriggerDraft(draft, { kind: 'add', clientId: 'c1', trigger: { ...schedule('0 2 * * *'), enabled: true } });
        const created = recordingWriter();
        const result = await saveWorkflowTriggerDraft({ workflow: 'wf-1', project: PROJECT, set: null, draft: withAdd, writer: created.writer });
        expect(result.kind).toBe('saved');
        expect(created.calls).toEqual([['add', { workflow: 'wf-1', project: other, trigger: { ...schedule('0 2 * * *'), enabled: true }, inputs: { version: '0.3' } }]]);
    });

    it('saves several removed and several new triggers although each write replaces the set', async () => {
        const removed = ['t1', 't2', 't3'].map(id => AutomationTriggerIdSchema.parse(id));
        let draft: WorkflowTriggerDraft = { ...EMPTY_WORKFLOW_TRIGGER_DRAFT, removes: removed };
        for (const [index, clientId] of ['a1', 'a2', 'a3'].entries()) {
            draft = editWorkflowTriggerDraft(draft, { kind: 'add', clientId, trigger: { ...schedule(`0 ${index + 4} * * *`), enabled: true } });
        }
        // Home accepts one write for each revision of the set and refuses another that started from the same one.
        let revision = 7;
        const write = async () => {
            const from = revision;
            await Promise.resolve();
            if (revision !== from) throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict' });
            revision += 1;
            return { set: triggerSet(revision, []), triggerId: AutomationTriggerIdSchema.parse(`trigger-${revision}`) };
        };
        const acknowledged: string[] = [];
        const result = await saveWorkflowTriggerDraft({ workflow: 'wf-1', project: PROJECT, draft,
            set: triggerSet(7, [savedTrigger('t1', '0 1 * * *'), savedTrigger('t2', '0 2 * * *'), savedTrigger('t3', '0 3 * * *')]),
            writer: { add: write, update: write, remove: write },
            onAcknowledged: (edit) => { acknowledged.push(edit.kind); } });
        expect(result).toMatchObject({ kind: 'saved', set: { revision: 13 } });
        expect(acknowledged).toEqual(['remove', 'remove', 'remove', 'add', 'add', 'add']);
    });

    it('skips the redundant revision preflight when a push explicitly names changedWorkflowDefinitionIds (R2-UI-11)', async () => {
        const { shouldCheckWorkflowDefinitionRevisionOnPush } = await import('../library/workflowLibraryReads');
        expect(shouldCheckWorkflowDefinitionRevisionOnPush({
            source: 'socket',
            changedWorkflowDefinitionIds: ['wf-1'],
        })).toBe(false);
        expect(shouldCheckWorkflowDefinitionRevisionOnPush({
            source: 'socket',
            changedWorkflowDefinitionIds: undefined,
        })).toBe(true);
        expect(shouldCheckWorkflowDefinitionRevisionOnPush({
            source: 'connected',
            changedWorkflowDefinitionIds: undefined,
        })).toBe(false);
    });
});
