import { describe, expect, it, vi } from 'vitest';
import { normalizeWorkflowIngress} from '@happier-dev/protocol/workflows/workflowValidationV1';
import { WorkflowAttachedTriggerPageV1Schema, WorkflowTriggerSetV1Schema, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { AutomationActionTriggerSchema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

const { projectAccountTriggerRows, projectAlsoRunsHereRows, accountTriggerRemoval } = await import('./accountTriggerRows');
const { formatClockTime } = await import('./triggerSchedule');

function daily(id: string, scheduleExpr: string, enabled = true) {
    return {
        id, revision: 1, enabled, createdAt: 1, updatedAt: 1, kind: 'schedule', triggerDefinitionEnvelope: null, nextRunAt: null,
        schedule: { kind: 'cron', scheduleExpr, everyMs: null, timezone: null },
    };
}

function inline(blocks: unknown[]) {
    const outcome = normalizeWorkflowIngress({ version: 1, blocks });
    if (outcome.kind !== 'parsed') throw new Error('fixture must normalize');
    return { kind: 'inline' as const, definition: outcome.definition };
}

function set(automationId: string, overrides: Record<string, unknown>): WorkflowTriggerSetV1 {
    return WorkflowTriggerSetV1Schema.parse({ automationId, revision: 1, enabled: true, health: 'available', triggers: [], ...overrides });
}

describe('projectAccountTriggerRows', () => {
    it('shows a trigger that waits since the key changed as paused, in both lists, and leaves a turned-off one alone', () => {
        const pausedTriggers = new Set(['t1', 't2']);
        const sets = [set('weekly', { triggers: [daily('t1', '0 7 * * *'), daily('t2', '0 8 * * *', false), daily('t3', '0 9 * * *')] })];
        const attached = ['t1', 't2', 't3'].map(triggerId => ({ automationId: 'weekly', triggerId, workflowDefinitionId: null, relation: 'direct',
            enabled: triggerId !== 't2', revision: 1, summary: { kind: 'schedule', schedule: daily(triggerId, '0 7 * * *').schedule },
            setUpBy: { accountId: 'viewer', displayName: null } }));
        const attachedPage = WorkflowAttachedTriggerPageV1Schema.parse({ attached, nextCursor: null, skippedNotSharedCount: 0 });
        for (const rows of [projectAccountTriggerRows({ sets, pausedTriggers, resolveWorkflowTitle: () => null }),
            projectAccountTriggerRows({ sets: [], attachedPage, accountId: 'viewer', pausedTriggers, resolveWorkflowTitle: () => null })]) {
            expect(rows.map(row => row.sourceWarning)).toEqual(['standingPermissions.pausedTitle', undefined, undefined]);
        }
    });
    it('marks direct rows authored by this Account yours and presents other or context rows read only', () => {
        const attachedPage = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [
            { automationId: 'own-direct', triggerId: 't1', workflowDefinitionId: null, relation: 'direct',
                enabled: true, revision: 1, summary: { kind: 'schedule', schedule: daily('t1', '0 7 * * *').schedule },
                setUpBy: { accountId: 'viewer', displayName: null } },
            { automationId: 'other-direct', triggerId: 't2', workflowDefinitionId: null, relation: 'direct',
                enabled: true, revision: 1, summary: { kind: 'schedule', schedule: daily('t2', '0 7 * * *').schedule },
                setUpBy: { accountId: 'other', displayName: null } },
            { automationId: 'own-context', triggerId: 't3', workflowDefinitionId: null, relation: 'context',
                enabled: true, revision: 1, summary: { kind: 'schedule', schedule: daily('t3', '0 7 * * *').schedule },
                setUpBy: { accountId: 'viewer', displayName: null } },
        ], nextCursor: null, skippedNotSharedCount: 0 });
        expect(projectAccountTriggerRows({ sets: [], attachedPage, accountId: 'viewer', resolveWorkflowTitle: () => null }))
            .toMatchObject([{ yours: true, readOnly: false }, { yours: false, readOnly: true }, { yours: true, readOnly: true }]);
    });
    it('leaves "Off" to the row\'s own state word, so a turned-off trigger never reads "Off · Off" (FIN-DESIGN-ACCEPT-2 F11)', () => {
        const attachedPage = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [
            { automationId: 'off-direct', triggerId: 't1', workflowDefinitionId: null, relation: 'direct',
                enabled: false, revision: 1, summary: { kind: 'schedule', enabled: false, schedule: daily('t1', '0 7 * * *').schedule },
                setUpBy: { accountId: 'viewer', displayName: null } },
        ], nextCursor: null, skippedNotSharedCount: 0 });
        const [attached] = projectAccountTriggerRows({ sets: [], attachedPage, accountId: 'viewer', resolveWorkflowTitle: () => null });
        expect(attached?.off).toBe(true);
        expect(attached?.title).not.toContain('workflows.triggers.row.off');
        const [inlineRow] = projectAccountTriggerRows({ sets: [set('off-inline', { enabled: false, triggers: [daily('t2', '0 7 * * *', false)] })], accountId: 'viewer', resolveWorkflowTitle: () => null });
        expect(inlineRow?.off).toBe(true);
        expect(inlineRow?.title).not.toContain('workflows.triggers.row.off');
        // Turned off here, but the Broker that may start it hasn't confirmed.
        const [pendingRow] = projectAccountTriggerRows({ sets: [set('pending-inline', { enabled: false, turnOffPending: true, triggers: [daily('t3', '0 7 * * *', false)] })], accountId: 'viewer', resolveWorkflowTitle: () => null });
        expect(pendingRow).toMatchObject({ off: false, turnOffPending: true });
    });

    it('projects a saved Action attachment through the ordinary trigger row owner', () => {
        const trigger = AutomationActionTriggerSchema.parse({ kind: 'action', phase: 'before', mode: 'wait', onFailure: 'ask',
            actionIds: ['machines.command.run'] });
        const rows = projectAccountTriggerRows({ resolveWorkflowTitle: () => 'Shared check', sets: [
            set('action-check', { target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000001' },
                triggers: [{ ...trigger, id: 'action-trigger', revision: 1, enabled: true, createdAt: 1, updatedAt: 1 }] }),
        ] });
        expect(rows).toMatchObject([{ automationId: 'action-check', triggerId: 'action-trigger', subtitle: 'Shared check', off: false }]);
    });
    it('keeps every selected saved and inline attachment independently of execution placement', () => {
        const workflow = '00000000-0000-4000-8000-000000000001';
        const attachedPage = WorkflowAttachedTriggerPageV1Schema.parse({
            attached: [
                { automationId: 'saved', triggerId: 'saved-direct', workflowDefinitionId: workflow,
                    relation: 'direct', enabled: false, revision: 2,
                    summary: { kind: 'schedule', schedule: daily('saved-direct', '0 7 * * *').schedule },
                    setUpBy: { accountId: 'owner', displayName: 'Owner' } },
                { automationId: 'inline', triggerId: 'inline-context', workflowDefinitionId: null,
                    relation: 'context', enabled: true, revision: 3,
                    summary: { kind: 'schedule', schedule: daily('inline-context', '0 19 * * *').schedule },
                    setUpBy: { accountId: 'member', displayName: null } },
            ], nextCursor: 'selected-next', skippedNotSharedCount: 4,
        });
        const input = { attachedPage, resolveWorkflowTitle: () => 'Saved workflow',
            subject: { kind: 'machine' as const, machineId: 'viewed-machine' },
            sets: [
                set('saved', { target: { kind: 'workflow', ref: workflow }, project: { machineId: 'elsewhere', directory: '~' },
                    triggers: [daily('saved-direct', '0 7 * * *', false)] }),
                set('inline', { target: inline(['Run here']), project: { machineId: 'elsewhere', directory: '~' },
                    triggers: [daily('inline-context', '0 19 * * *')] }),
                set('unselected', { target: inline(['Unrelated']), project: { machineId: 'viewed-machine', directory: '~' },
                    triggers: [daily('unselected-trigger', '0 9 * * *')] }),
            ] };
        const rows = projectAccountTriggerRows(input);
        expect(rows.map(row => row.triggerId)).toEqual(['saved-direct', 'inline-context']);
        expect(rows).toMatchObject([
            { subtitle: 'Saved workflow', off: true, relation: 'schedule', setUpBy: { accountId: 'owner', displayName: 'Owner' },
                attachment: attachedPage.attached[0] },
            { off: false, relation: 'schedule', setUpBy: { accountId: 'member', displayName: null }, attachment: attachedPage.attached[1] },
        ]);
    });
    it('says on a page\'s own row that its monthly limit paused the schedule', () => {
        const pausedUntil = Date.now() + 86_400_000;
        const attachedPage = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [
            { automationId: 'report', triggerId: 'monthly', workflowDefinitionId: null, relation: 'direct', enabled: true, revision: 1,
                summary: { kind: 'schedule', schedule: daily('monthly', '0 7 1 * *').schedule }, setUpBy: { accountId: 'viewer', displayName: null } },
        ], nextCursor: null, skippedNotSharedCount: 0 });
        const row = (pauseSource?: 'spending_limit') => projectAccountTriggerRows({ attachedPage, accountId: 'viewer', resolveWorkflowTitle: () => null,
            sets: [set('report', { triggers: [{ ...daily('monthly', '0 7 1 * *'), pausedUntil, ...(pauseSource ? { pauseSource } : {}) }] })] })[0];
        expect(row('spending_limit')?.sourceWarning).toContain('stayInCharge.limitMonthlyPaused');
        expect(row()?.sourceWarning).toBeUndefined();
    });
    it.each(['before', 'after'] as const)('retains %s Action and latest-started Run facts without an opened Workflow body', phase => {
        const startedAt = '2026-11-17T01:00:00.000Z';
        const attachedPage = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [{
            automationId: 'shared-check', triggerId: 'shared-trigger',
            workflowDefinitionId: '00000000-0000-4000-8000-000000000001',
            workflowAccess: { ownerAccountId: 'author', access: 'view' },
            relation: 'context', enabled: true, revision: 3,
            summary: { kind: 'action', phase, actionIds: ['machines.command.run'] },
            setUpBy: { accountId: 'author', displayName: 'Author' },
            lastRun: { id: '00000000-0000-4000-8000-000000000002', state: 'running', workflowCustodyState: null,
                attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, createdAt: startedAt, startedAt },
        }], nextCursor: null, skippedNotSharedCount: 0 });
        const rows = projectAccountTriggerRows({ sets: [], attachedPage, resolveWorkflowTitle: () => 'Shared check' });
        expect(rows).toMatchObject([{ subtitle: 'Shared check', relation: phase,
            setUpBy: { accountId: 'author', displayName: 'Author' }, outcome: { state: 'running', atMs: Date.parse(startedAt) } }]);
        expect(rows[0]?.attachment).toBe(attachedPage.attached[0]);
    });
    it('names an inline document with declared inputs without flattening it to a form preset', () => {
        const base = inline([{ kind: 'step', id: 'digest', name: 'Morning digest',
            document: { text: 'Summarize project activity and include open issues.', references: [], attachments: [] },
            input: [], result: { kind: 'text' } }]);
        const target = { ...base, definition: { ...base.definition,
            inputs: [{ name: 'topic', valueType: 'string' as const, required: false }] } };
        const rows = projectAccountTriggerRows({ resolveWorkflowTitle: () => null,
            sets: [set('digest', { target, triggers: [] })] });
        // A manual set is told apart by what it runs, so that leads and "Manual" is the quiet line.
        expect(rows[0]?.title).toBe('Morning digest');
        expect(rows[0]?.subtitle).toBe('workflows.triggers.summary.manual');
    });
    it('shows the legacy prompt and retained placements in the column, including an unreadable legacy row', () => {
        const rows = projectAccountTriggerRows({ resolveWorkflowTitle: () => null, sets: [
            set('legacy', { legacy: { editable: false, reason: 'created_in_0_2', placements: [] },
                target: inline(['Review release\nInclude changelog']), triggers: [daily('old', '0 9 * * *')] }),
            set('locked', { legacy: { editable: false, reason: 'created_in_0_2' }, health: 'source_unavailable', triggers: [] }),
        ] });
        expect(rows[0]?.subtitle).toContain('Review release\nInclude changelog');
        expect(rows[0]?.subtitle).toContain('workflows.triggers.row.legacyCreated');
        expect(rows[0]?.subtitle).toContain('workflows.triggers.row.machines(count=0)');
        expect(rows[1]?.subtitle).not.toContain('workflows.triggers.row.workflowUnavailable');
        expect(rows[1]?.off).toBe(false);
    });
    it.each([
        [{ sourceUnavailableCode: 'machine_offline' }, 'workflows.triggers.row.sourceComputerOff(machine=null)'],
        [{ sourceUnavailableCode: 'machine_unavailable' }, 'workflows.triggers.row.sourceComputerOff(machine=null)'],
        [{ sourceUnavailableCode: 'target_unavailable' }, 'workflows.triggers.row.sourceFolderUnusable'],
        [{}, 'workflows.triggers.row.sourceFileMissing(file=nightly.yaml)'],
        [{ sourceUnavailableCode: 'invalid_input' }, 'workflows.triggers.row.sourceFileMistake(file=nightly.yaml)'],
    ])('says why a repository schedule cannot start: %j', (state, reason) => {
        const unavailable = { ...set('nightly', { health: 'source_unavailable',
            target: { kind: 'workflow', ref: 'repo:.happier/workflows/nightly.yaml' }, triggers: [daily('t1', '0 2 * * *')] }), ...state };
        const [row] = projectAccountTriggerRows({ resolveWorkflowTitle: () => null, sets: [unavailable as WorkflowTriggerSetV1] });
        expect(row).toMatchObject({ subtitle: reason, off: false });
        expect(row).not.toHaveProperty('sourceGone');
    });
    it('reads each Account inline set as "{when}" over what it runs, from the trigger owner\'s list', () => {
        const rows = projectAccountTriggerRows({
            resolveWorkflowTitle: () => null,
            sets: [
                set('digest', { target: inline([{ kind: 'step', id: 'digest', name: 'Morning digest',
                    document: { text: 'Summarize project activity and include open issues.' } }]),
                    triggers: [daily('t1', '0 7 * * *'), daily('t2', '0 19 * * *')] }),
                set('off', { target: inline(['Weekly report']), triggers: [daily('t3', '0 9 * * 1', false)] }),
                set('gone', { health: 'source_unavailable', triggers: [daily('t4', '0 8 * * *')] }),
            ],
        });
        expect(rows).toEqual([
            {
                automationId: 'digest',
                triggerId: 't1',
                title: `workflows.triggers.summary.everyDayAt(time=${formatClockTime({ hour: 7, minute: 0 })})`,
                glyph: 'clock',
                subtitle: 'Morning digest',
                off: false,
            },
            expect.objectContaining({ automationId: 'digest', triggerId: 't2', title: `workflows.triggers.summary.everyDayAt(time=${formatClockTime({ hour: 19, minute: 0 })})` }),
            // Off when every trigger of the set is off, not only when the set is.
            expect.objectContaining({ automationId: 'off', off: true }),
            expect.objectContaining({ automationId: 'gone', subtitle: 'workflows.triggers.row.workflowUnavailable' }),
        ]);
    });
    it('holds a linked workflow row\'s name while its header is still being read, with the Action phase glyph', () => {
        const workflow = '00000000-0000-4000-8000-000000000009';
        const summary = { kind: 'action', phase: 'before', mode: 'wait', onFailure: 'ask', actionIds: ['deployments.deploy'] };
        const attachedPage = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [
            { automationId: 'linked', triggerId: 't1', workflowDefinitionId: workflow, relation: 'direct', enabled: true, revision: 1,
                summary, setUpBy: { accountId: 'viewer', displayName: null } },
        ], nextCursor: null, skippedNotSharedCount: 0 });
        const project = (pending: boolean, title: string | null) => projectAccountTriggerRows({ sets: [], attachedPage, accountId: 'viewer',
            resolveWorkflowTitle: () => title, isWorkflowTitlePending: (ref) => pending && ref === workflow });
        expect(project(true, null)[0]).toMatchObject({ subtitlePending: true, glyph: 'sign-in' });
        const settled = project(false, 'Pre-deploy checks')[0];
        expect(settled).toMatchObject({ subtitle: 'Pre-deploy checks', glyph: 'sign-in' });
        expect(settled?.subtitlePending).toBeUndefined();
    });
});

describe('an attached automation holding its own steps', () => {
    const attachedPage = WorkflowAttachedTriggerPageV1Schema.parse({ attached: [{ automationId: 'own-steps', triggerId: 't1',
        workflowDefinitionId: null, relation: 'direct', enabled: true, revision: 1, setUpBy: { accountId: 'viewer', displayName: null },
        summary: { kind: 'sessionLifecycle', events: ['parentTurnCompleted'] } }], nextCursor: null, skippedNotSharedCount: 0 });
    it('waits for its steps to be read, and is never called gone because the page only lists it', () => {
        const project = (setsPending: boolean) => projectAccountTriggerRows({ sets: [], attachedPage, accountId: 'viewer',
            resolveWorkflowTitle: () => null, setsPending })[0];
        expect(project(true)).toMatchObject({ subtitlePending: true });
        expect(project(false)).toMatchObject({ subtitle: 'workflows.triggers.then.runWorkflow' });
        expect(project(false)?.subtitlePending).toBeUndefined();
    });
});

describe('projectAlsoRunsHereRows', () => {
    const habit = '00000000-0000-4000-8000-0000000000a1';
    const nightly = '00000000-0000-4000-8000-0000000000a2';
    const attached = (automationId: string, triggerId: string, workflowDefinitionId: string, enabled: boolean, cron: string, accountId = 'viewer') => ({
        automationId, triggerId, workflowDefinitionId, relation: 'context' as const, enabled, revision: 1,
        summary: { kind: 'schedule' as const, enabled, schedule: daily(triggerId, cron).schedule }, setUpBy: { accountId, displayName: null } });
    const project = (rows: ReturnType<typeof attached>[]) => projectAlsoRunsHereRows(projectAccountTriggerRows({ sets: [],
        attachedPage: WorkflowAttachedTriggerPageV1Schema.parse({ attached: rows, nextCursor: null, skippedNotSharedCount: 0 }),
        accountId: 'viewer', resolveWorkflowTitle: ref => ref === habit ? 'Review my changes' : 'Nightly sweep' }));

    it('lists one workflow once when two of its triggers also run here (U8-R2 SH1), on while either trigger is on', () => {
        const rows = project([
            attached('habit-set', 'finished', habit, false, '0 7 * * *'),
            attached('habit-set', 'current', habit, true, '0 7 * * *'),
            attached('nightly-set', 'n1', nightly, true, '0 3 * * *'),
        ]);
        expect(rows.map(row => row.subtitle)).toEqual(['Review my changes', 'Nightly sweep']);
        expect(rows[0]).toMatchObject({ off: false, triggerId: 'current' });
        expect(rows[0]?.title).toBe(project([attached('habit-set', 'current', habit, true, '0 7 * * *')])[0]?.title);
    });
    it('says each distinct when of the one workflow on its row, and keeps different authors apart', () => {
        const [row, ...rest] = project([
            attached('habit-set', 'morning', habit, true, '0 7 * * *'),
            attached('habit-set', 'night', habit, true, '0 3 * * *'),
        ]);
        expect(rest).toHaveLength(0);
        const morning = project([attached('habit-set', 'morning', habit, true, '0 7 * * *')])[0]!.title;
        const night = project([attached('habit-set', 'night', habit, true, '0 3 * * *')])[0]!.title;
        expect(row?.title).toContain(morning);
        expect(row?.title).toContain(night);
        expect(project([
            attached('mine', 't1', habit, true, '0 7 * * *'),
            attached('theirs', 't2', habit, true, '0 7 * * *', 'other'),
        ])).toHaveLength(2);
    });
});

describe('accountTriggerRemoval', () => {
    const steps = inline(['Look at the logs']);
    it('removes an inline Workflow with its only trigger, so no empty Manual Workflow remains', () => {
        expect(accountTriggerRemoval(set('a1', { target: steps, triggers: [daily('t1', '0 3 * * *')] }), AutomationTriggerIdSchema.parse('t1')))
            .toEqual({ automationId: 'a1' });
    });
    it('removes only the trigger while the inline Workflow keeps other triggers', () => {
        expect(accountTriggerRemoval(set('a1', { target: steps, triggers: [daily('t1', '0 3 * * *'), daily('t2', '0 4 * * *')] }), AutomationTriggerIdSchema.parse('t1')))
            .toEqual({ automationId: 'a1', triggerId: 't1' });
    });
    it('keeps a saved Workflow\'s Manual set when its last trigger is removed', () => {
        expect(accountTriggerRemoval(set('a1', { target: { kind: 'workflow', ref: '11111111-1111-4111-8111-111111111111' }, triggers: [daily('t1', '0 3 * * *')] }), AutomationTriggerIdSchema.parse('t1')))
            .toEqual({ automationId: 'a1', triggerId: 't1' });
    });
    it('removes the whole set for a Manual row with no trigger id', () => {
        expect(accountTriggerRemoval(set('a1', { target: steps }), null)).toEqual({ automationId: 'a1' });
    });
});
