import { describe, expect, it, vi } from 'vitest';
import { WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WorkflowDefinitionListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

const { describeAccountWorkflowLibraryRecord, projectWorkflowLibraryRecords } = await import('./workflowLibraryCollection');

const schedule = (id: string, hour: number) => ({ id, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
    triggerDefinitionEnvelope: null, nextRunAt: null,
    schedule: { kind: 'cron', scheduleExpr: `0 ${hour} * * *`, everyMs: null, timezone: null } });
function set(automationId: string, overrides: Record<string, unknown>): WorkflowTriggerSetV1 {
    return WorkflowTriggerSetV1Schema.parse({ automationId, revision: 1, enabled: true, health: 'available', triggers: [schedule('t1', 9)], ...overrides });
}
const project = (accountTriggers: readonly WorkflowTriggerSetV1[]) => projectWorkflowLibraryRecords({
    definitions: { library: [], sharedWithYou: [] }, accountTriggers, summaries: null, automationSummaries: null });

// R12 M12 (FIN ruling): a spent one-time trigger reads in the editor's phrase family in the Library too.
describe('spent one-time trigger in the Library row', () => {
    const onceAt = Date.UTC(2026, 10, 25, 6, 55);
    const once = { ...schedule('t1', 9), remainingOccurrences: 0, nextRunAt: null,
        schedule: { kind: 'once', scheduledAt: onceAt } };
    const spent = set('once', { triggers: [once] });
    it.each([
        ['missed', 'workflows.triggers.once.missedOn'],
        ['succeeded', 'workflows.triggers.once.ranOn'],
        ['cancelled', 'workflows.triggers.once.stoppedOn'],
    ] as const)('says a spent trigger whose Run %s ended in the dated past tense, not Completed · Once at', async (state, key) => {
        const { formatOnceScheduleInstant } = await import('../triggers/triggerSchedule');
        const admitted = set('once', { triggers: [{ ...once, spentOnceRun: {
            runState: state, startedAt: state === 'succeeded' ? onceAt : null,
        } }] });
        const { triggerSummary } = describeAccountWorkflowLibraryRecord(admitted);
        expect(triggerSummary).toContain(key);
        expect(triggerSummary).toContain(formatOnceScheduleInstant(onceAt));
        expect(triggerSummary).not.toContain('workflows.runState');
        expect(triggerSummary).not.toContain('workflows.triggers.once.at');
    });
    it('states consumption without claiming a start when the exact occurrence outcome is unavailable', () => {
        expect(describeAccountWorkflowLibraryRecord(spent).triggerSummary).toBe('workflows.triggers.once.noMoreOccurrences');
    });

    it('uses the admitted outcome of the matching saved definition occurrence only', () => {
        const definitionId = '10000000-0000-4000-8000-000000000089';
        const admitted = set('once', { target: { kind: 'workflow', ref: definitionId },
            triggers: [{ ...once, spentOnceRun: { runState: 'missed', startedAt: null } }] });
        const summary = (scheduledAt: number, nextRunAt: number | null) => {
            const { definitions } = WorkflowDefinitionListResultV1Schema.parse({ definitions: [{
                kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
                metadata: { title: 'Saved schedule' }, contentStatus: 'available', stepCount: 1, nextRunAt,
                triggers: [{ automationId: 'once', triggerId: 't1', enabled: true, kind: 'schedule',
                    schedule: { kind: 'once', scheduledAt }, remainingOccurrences: 1, nextRunAt }],
            }] });
            return projectWorkflowLibraryRecords({ definitions: { library: definitions, sharedWithYou: [] },
                accountTriggers: [admitted], summaries: null, automationSummaries: null })[0]?.triggerSummary;
        };
        expect(summary(onceAt, onceAt)).toContain('workflows.triggers.once.missedOn');
        expect(summary(onceAt + 60_000, onceAt + 60_000)).toContain('workflows.triggers.once.at');
    });
});

it.each(['library', 'sharedWithYou'] as const)('shows that the first trigger is Off in %s even when the second can run', group => {
    const summarize = (secondEnabled: boolean, needsYouRunId: string | null = null) => {
        const { definitions } = WorkflowDefinitionListResultV1Schema.parse({ definitions: [{
            kind: 'workflow-definition.v1', definitionId: '10000000-0000-4000-8000-000000000089',
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Two schedules' },
            contentStatus: 'available', stepCount: 1, nextRunAt: null,
            triggers: [false, secondEnabled].map((enabled, index) => ({
                automationId: 'pair', triggerId: 'schedule-' + index, kind: 'schedule', enabled,
                schedule: schedule('schedule-' + index, 9 + index).schedule, nextRunAt: null,
            })),
        }] });
        return projectWorkflowLibraryRecords({
            definitions: { library: [], sharedWithYou: [], [group]: definitions },
            accountTriggers: [], automationSummaries: null,
            summaries: needsYouRunId === null ? null : new Map(definitions.map(({ definitionId }) => [definitionId, {
                sourceArtifactId: definitionId, lastRun: null, recent: [], needsYouCount: 1, needsYouRunId,
            }])),
        })[0]?.triggerSummary;
    };
    expect(summarize(true)).toContain('workflows.triggers.row.off');
    expect(summarize(false)).not.toContain('workflows.triggers.row.off');
    expect(summarize(false, 'needs-you-run')).toContain('workflows.triggers.row.off');
});

it('tells two schedules of the same name apart by the words their own steps were saved with', () => {
    const definition = { version: 1, inputs: [{ name: 'targets', valueType: 'json', required: true }],
        blocks: [{ kind: 'action', id: 'publish', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'x' } } }] };
    const post = (id: string, description: string | null, target: object = { kind: 'inline', definition }) => set(id, {
        name: 'Publish scheduled social post', target,
        context: { executionTarget: { kind: 'session' }, inputs: { targets: [{ scheduledPostId: id }] },
            inlineDefinition: definition, display: { name: 'Publish scheduled social post', description } },
    });
    const rows = project([post('first', 'Tomatoes are in\n\nSow them now'), post('second', 'Winter hours'), post('bare', null),
        post('saved', 'What the Workflow does', { kind: 'workflow', ref: '10000000-0000-4000-8000-000000000091' })]);
    const line = (id: string) => rows.find(row => row.key === `account-trigger:${id}`)!;
    const plain = line('bare').triggerSummary;
    expect(new Set(rows.map(row => row.name))).toEqual(new Set(['Publish scheduled social post']));
    expect(line('first').triggerSummary).toBe(`${plain} ·\u00A0Tomatoes are in Sow them now`);
    expect(line('second').triggerSummary).toBe(`${plain} ·\u00A0Winter hours`);
    // A saved Workflow describes itself on its own page.
    expect(line('saved').triggerSummary).toBe(plain);
});

it('needs the person while an enabled trigger still starts an older version', () => {
    const definitionId = '10000000-0000-4000-8000-000000000090';
    const { definitions } = WorkflowDefinitionListResultV1Schema.parse({ definitions: [{
        kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 2 }, metadata: { title: 'Nightly check' },
        contentStatus: 'available', stepCount: 1, nextRunAt: null, triggers: [],
    }] });
    const read = (patch: Partial<WorkflowTriggerSetV1>, previous?: ReturnType<typeof projectWorkflowLibraryRecords>) => projectWorkflowLibraryRecords({
        definitions: { library: definitions, sharedWithYou: [] }, summaries: null, automationSummaries: null, previous,
        accountTriggers: [set('nightly', { target: { kind: 'workflow', ref: definitionId }, triggers: [schedule('timer', 9)], ...patch })] });
    const current = read({});
    expect(current).toMatchObject([{ key: definitionId, state: null }]);
    expect(read({ armedWorkflowOutdated: true }, current)).toMatchObject([{ key: definitionId, state: 'needsYou' }]);
    // Off, it starts nothing.
    expect(read({ armedWorkflowOutdated: true, enabled: false })).toMatchObject([{ state: null }]);
});

describe('retained triggers whose Workflow is gone', () => {
    it('presents deployment observer identity names as Events while retaining each distinct enrollment', () => {
        // Account C/#164: each Environment has separate failed/succeeded observation-only definitions.
        const observers = ['cmwg2ttqc01hwmcswcfldvi20', 'cmwg2l6dk01efmcswm2v53btb'].flatMap(environmentId =>
            ['deployment-failed', 'deployment-succeeded'].map(localId => set(`${environmentId}-${localId}`, {
                name: environmentId,
                observationOnly: { kind: 'observationOnly', templateVersion: 1,
                    deploymentEnvironment: { serverId: 'home', projectSourceId: 'project', environmentId } },
                triggers: [{ id: `${environmentId}-${localId}`, revision: 0, enabled: true, createdAt: 1, updatedAt: 1,
                    kind: 'pluginEvent', eventRef: { pluginId: 'happier.machine.services', localId },
                    sourceSelectorId: '00000000-0000-4000-8000-000000000002', sourceContractVersion: 1,
                    observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
                    // Opaque persisted Event content is not opened by the Library projection.
                    triggerDefinitionEnvelope: 'retained-event-envelope' }],
            })));
        const authored = set('authored', { ...observers[0], automationId: 'authored', name: 'Production alerts' });
        const rows = project([...observers, authored]);
        expect(rows).toHaveLength(5);
        expect(rows).toEqual(expect.arrayContaining(observers.map(observer => expect.objectContaining({
            key: `account-trigger:${observer.automationId}`,
            name: observer.automationId.endsWith('-deployment-succeeded')
                ? 'workflows.triggers.summary.event(event=Deployment succeeded,sentenceEvent=deployment succeeded)'
                : 'workflows.triggers.summary.event(event=Deployment failed,sentenceEvent=deployment failed)',
        }))));
        expect(rows.find(row => row.key === 'account-trigger:authored')?.name).toBe('Production alerts');
    });

    it('lists a definition once across list sources and presents unreadable earlier-build content', () => {
        const definitionId = 'cmwg2ttqc01hwmcswcfldvi20';
        const { definitions } = WorkflowDefinitionListResultV1Schema.parse({ definitions: [{
            kind: 'workflow-definition.v1', definitionId, revision: null, metadata: { title: definitionId },
            triggers: [], nextRunAt: null, contentStatus: 'unavailable', stepCount: null,
            contentUnavailableReason: 'history_not_readable',
        }] });
        const rows = projectWorkflowLibraryRecords({ definitions: { library: definitions, sharedWithYou: definitions },
            accountTriggers: [], summaries: null, automationSummaries: null });
        expect(rows.map(row => row.name)).toEqual(['workflows.readState.historyTitle']);
    });
    it('lists overlapping trigger sources once', () => {
        const trigger = set('overlap', { name: 'Morning digest' });
        expect(project([trigger, trigger])).toHaveLength(1);
    });

    it('publishes the first count only after both inventories have settled', () => {
        const input = { definitions: { library: [], sharedWithYou: [] },
            accountTriggers: [set('digest', { name: 'Morning digest' })], summaries: null, automationSummaries: null };
        expect(projectWorkflowLibraryRecords({ ...input, inventoryPending: true })).toEqual([]);
        const settled = projectWorkflowLibraryRecords(input);
        expect(projectWorkflowLibraryRecords({ ...input, inventoryPending: true, previous: settled })).toBe(settled);
        expect(projectWorkflowLibraryRecords(input))
            .toMatchObject([{ key: 'account-trigger:digest', group: 'library' }]);
    });

    it('names an unnamed standalone Action and describes its before trigger without a saved Workflow', () => {
        const standalone = set('action-only', {
            target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [
                { kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
                    input: { message: { kind: 'literal', value: 'The review is ready' } } },
            ] } },
            triggers: [{ id: 'before', kind: 'action', phase: 'before', actionIds: ['machines.command.run'],
                mode: 'wait', enabled: true, revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        expect(describeAccountWorkflowLibraryRecord(standalone)).toMatchObject({
            name: 'workflows.triggers.then.notifyMe',
            triggerSummary: expect.stringContaining('workflows.triggers.link.beforeAction'),
        });
    });

    it('reserves the linked Workflow row until its definition supplies the name', () => {
        const definitionId = '11111111-1111-4111-8111-111111111111';
        const input = { definitions: { library: [], sharedWithYou: [] },
            accountTriggers: Array.from({ length: 63 }, (_, index) => set(`linked-${index}`, {
                target: { kind: 'workflow', ref: definitionId },
            })), summaries: null, automationSummaries: null };
        expect(projectWorkflowLibraryRecords({ ...input, savedLibraryIncomplete: true })).toEqual([]);
        const { definitions } = WorkflowDefinitionListResultV1Schema.parse({ definitions: [{
            kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'Deploy verification' }, triggers: [], nextRunAt: null,
            contentStatus: 'available', stepCount: 1,
        }] });
        expect(projectWorkflowLibraryRecords({ ...input, definitions: { library: definitions, sharedWithYou: [] } }))
            .toMatchObject([{ key: definitionId, group: 'library', name: 'Deploy verification' }]);
    });

    it('keeps an unavailable checkout schedule visible with its trigger identity', () => {
        const repository = set('checkout-nightly', { name: 'Checkout nightly', health: 'source_unavailable',
            target: { kind: 'workflow', ref: 'repo:.happier/workflows/nightly.yaml' },
            triggers: [schedule('nightly', 9)] });
        expect(projectWorkflowLibraryRecords({ definitions: { library: [], sharedWithYou: [] },
            accountTriggers: [repository], summaries: null, automationSummaries: null, savedLibraryIncomplete: true })).toMatchObject([{
            name: 'Checkout nightly', state: 'unavailable',
            openTarget: { kind: 'accountTrigger', automationId: 'checkout-nightly', triggerId: 'nightly' },
        }]);
    });

    it('labels an unreadable legacy record by its state rather than its stored identity', () => {
        const legacy = set('cmwg2ttqc01hwmcswcfldvi20', { name: 'cmwg2ttqc01hwmcswcfldvi20',
            health: 'source_unavailable', legacy: { editable: false, reason: 'created_in_0_2', lockedReason: 'decryption_failed' } });
        const rows = project([legacy]);
        expect(rows[0]?.name).toBe('workflows.triggers.row.templateDecryptionFailed');
    });
    it('reads the same for a deleted and a revoked Workflow: nothing tells the two apart', () => {
        const row = (automationId: string) => {
            const [record] = project([set(automationId, { health: 'source_unavailable' })]);
            if (!record || !('accountTrigger' in record)) throw new Error('Expected a retained trigger row');
            const { key: _key, accountTrigger: _set, openTarget, triggerOpenTargets, ...shown } = record;
            return { ...shown, triggerIds: [openTarget.triggerId, ...triggerOpenTargets.map(target => target.triggerId)] };
        };
        expect(row('deleted-source')).toEqual(row('revoked-source'));
        expect(row('deleted-source')).toMatchObject({ name: 'workflows.triggers.row.workflowUnavailable', group: 'library' });
    });

    it('is one row that removes the whole retained set, however many triggers it held', () => {
        const [record] = project([set('gone', { health: 'source_unavailable', triggers: [schedule('t1', 9), schedule('t2', 19)] })]);
        if (!record || !('accountTrigger' in record)) throw new Error('Expected a retained trigger row');
        expect(record.triggerOpenTargets).toEqual([{ kind: 'accountTrigger', automationId: 'gone', triggerId: null }]);
        expect(record.openTarget).toEqual({ kind: 'accountTrigger', automationId: 'gone', triggerId: null });
    });

    it('never renames a healthy trigger or a retained 0.2 automation', () => {
        const named = project([
            set('healthy', { name: 'Morning digest', target: { kind: 'workflow', ref: '11111111-1111-4111-8111-111111111111' } }),
            set('legacy', { name: 'Old cleanup', health: 'source_unavailable', legacy: { editable: false, reason: 'created_in_0_2', lockedReason: 'review_required' } }),
        ]);
        expect(named.map(row => row.name).sort()).toEqual(['Morning digest', 'Old cleanup']);
    });
});
