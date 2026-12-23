import { describe, expect, it } from 'vitest';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { EMPTY_WORKFLOW_TRIGGER_DRAFT, editWorkflowTriggerDraft } from '@/components/workflows/triggers/workflowTriggerDraft';

import { readWorkflowApprovalReading, readWorkflowApprovalStarts, type WorkflowApprovalStart } from './workflowApprovalStarts';

const runNow: WorkflowApprovalStart = { sourceKind: 'interactive' };
const github: WorkflowApprovalStart = { sourceKind: 'plugin_event' };
const careful = 'custom:careful';
const restricted = { profileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, from: 'outside_start' };
const nothing = { profileId: undefined, from: 'none' };

describe('the approval profile a Workflow step really gets', () => {
    it('says nothing applies when a person can only run it by hand', () => {
        expect(readWorkflowApprovalReading({ starts: [runNow] })).toEqual({ kind: 'one', outcome: nothing });
    });

    it('separates an outside start from the others when nothing was chosen', () => {
        expect(readWorkflowApprovalReading({ starts: [runNow, github, { sourceKind: 'schedule' }] }))
            .toEqual({ kind: 'byStart', outside: restricted, otherwise: nothing });
    });

    it('lets the workflow choice win over every start, an explicit Account settings choice included', () => {
        expect(readWorkflowApprovalReading({ workflow: careful, starts: [runNow, github] }))
            .toEqual({ kind: 'one', outcome: { profileId: careful, from: 'workflow' } });
        expect(readWorkflowApprovalReading({ workflow: null, starts: [runNow, github] }))
            .toEqual({ kind: 'one', outcome: { profileId: null, from: 'workflow' } });
    });

    it('lets the choice on a trigger win over the outside default', () => {
        expect(readWorkflowApprovalReading({ starts: [runNow, { ...github, trigger: careful }] }))
            .toEqual({ kind: 'byStart', outside: { profileId: careful, from: 'trigger' }, otherwise: nothing });
    });

    it('does not pick one answer when two outside starts differ', () => {
        expect(readWorkflowApprovalReading({ starts: [runNow, github, { ...github, trigger: careful }] })).toEqual({ kind: 'varies' });
    });

    // Each case mirrors what the materializer applies to the same step (`materializeWorkflowAcceptedSnapshotV1.selection.test.ts`).
    it('gives a trigger choice to the work its Run starts, while an existing Session keeps its own profile', () => {
        const chosenOnTrigger = [runNow, { ...github, trigger: careful }];
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: true, starts: chosenOnTrigger })).toEqual({ kind: 'followsSession' });
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: false, starts: chosenOnTrigger }))
            .toEqual({ kind: 'byStart', outside: { profileId: careful, from: 'trigger' }, otherwise: nothing });
    });

    it('still applies the outside default and a workflow choice inside an existing Session', () => {
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: true, starts: [github] })).toEqual({ kind: 'one', outcome: restricted });
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: true, starts: [runNow, github] })).toEqual({ kind: 'varies' });
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: true, workflow: careful, starts: [runNow, github] }))
            .toEqual({ kind: 'one', outcome: { profileId: careful, from: 'workflow' } });
    });

    it('claims nothing about starts it could not read', () => {
        expect(readWorkflowApprovalReading({ starts: null })).toBeNull();
        expect(readWorkflowApprovalReading({ workflow: careful, starts: null }))
            .toEqual({ kind: 'one', outcome: { profileId: careful, from: 'workflow' } });
    });
});

describe('every way an edited Workflow can start', () => {
    const pullRequest = { repository: 'happier-dev/happier', number: 42 };
    const row = { revision: 1, enabled: true, createdAt: 1, updatedAt: 1 };
    const watch = { ...row, id: 'watch', kind: 'prComment', pullRequest, sourceSessionId: 'session-1' };
    const nightly = { ...row, id: 'nightly', kind: 'schedule', nextRunAt: null, triggerDefinitionEnvelope: null,
        schedule: { kind: 'cron', scheduleExpr: '0 3 * * *', everyMs: null, timezone: 'Europe/Zurich' } };
    // A saved Event row as the trigger list answers it (`workflowTriggerActions`, projection).
    const event = { ...row, id: 'event', kind: 'pluginEvent', sourceSelectorId: 'source-1', triggerDefinitionEnvelope: 'stored-private-definition',
        eventRef: { pluginId: 'acme.forge', kind: 'event', localId: 'pushed', contractVersion: 1 } };
    const set = (triggers: object[], context: object = {}) => ({ ...WorkflowTriggerSetV1Schema.parse({ automationId: 'set-1', revision: 1, enabled: true,
        health: 'available', project: { machineId: 'machine-1', directory: '/src/happier' }, triggers: [] }), triggers, context }) as never;
    const reading = (saved: object[], context?: object, draft = EMPTY_WORKFLOW_TRIGGER_DRAFT) =>
        readWorkflowApprovalReading({ starts: readWorkflowApprovalStarts(set(saved, context), draft) });

    it('counts Run now, schedules and outside triggers, and no trigger that is turned off or removed', () => {
        expect(readWorkflowApprovalReading({ starts: readWorkflowApprovalStarts(null, EMPTY_WORKFLOW_TRIGGER_DRAFT) })).toEqual({ kind: 'one', outcome: nothing });
        expect(reading([nightly])).toEqual({ kind: 'one', outcome: nothing });
        expect(reading([nightly, watch])).toEqual({ kind: 'byStart', outside: restricted, otherwise: nothing });
        expect(reading([nightly, { ...watch, enabled: false }])).toEqual({ kind: 'one', outcome: nothing });
        expect(reading([watch], undefined, editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT,
            { kind: 'remove', triggerId: AutomationTriggerIdSchema.parse('watch') }))).toEqual({ kind: 'one', outcome: nothing });
    });

    it('reads the profile chosen on a pull request trigger, saved or just edited', () => {
        const chosen = { profileId: careful, from: 'trigger' };
        expect(reading([{ ...watch, defaultApprovalProfileId: careful }])).toEqual({ kind: 'byStart', outside: chosen, otherwise: nothing });
        expect(reading([watch], undefined, editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'update',
            triggerId: AutomationTriggerIdSchema.parse('watch'), trigger: { kind: 'prComment', enabled: true, pullRequest, defaultApprovalProfileId: careful } })))
            .toEqual({ kind: 'byStart', outside: chosen, otherwise: nothing });
    });

    it('reads the profile a saved Event trigger keeps, Account settings included', () => {
        expect(reading([event])).toEqual({ kind: 'byStart', outside: restricted, otherwise: nothing });
        expect(reading([{ ...event, defaultApprovalProfileId: careful }])).toEqual({ kind: 'byStart', outside: { profileId: careful, from: 'trigger' }, otherwise: nothing });
        expect(reading([{ ...event, defaultApprovalProfileId: null }])).toEqual({ kind: 'byStart', outside: { profileId: null, from: 'trigger' }, otherwise: nothing });
    });

    it('leaves a profile an Agent saved into the Workflow out of what outside events start', () => {
        const savedBy = (kind: 'person' | 'agent') => readWorkflowApprovalReading({ workflow: careful, starts: readWorkflowApprovalStarts({
            ...set([watch, nightly]) as object, target: { kind: 'workflow', ref: '22222222-2222-4222-8222-222222222222' },
            sourceSavedBy: { kind, accountId: 'account-a' } } as never, EMPTY_WORKFLOW_TRIGGER_DRAFT) });
        const fromWorkflow = { profileId: careful, from: 'workflow' };
        expect(savedBy('person')).toEqual({ kind: 'one', outcome: fromWorkflow });
        expect(savedBy('agent')).toEqual({ kind: 'byStart', outside: restricted, otherwise: fromWorkflow });
        const onStep = (kind: 'person' | 'agent') => readWorkflowApprovalReading({ step: careful, starts: readWorkflowApprovalStarts({
            ...set([watch, nightly]) as object, target: { kind: 'workflow', ref: '22222222-2222-4222-8222-222222222222' },
            sourceSavedBy: { kind, accountId: 'account-a' } } as never, EMPTY_WORKFLOW_TRIGGER_DRAFT) });
        const fromStep = { profileId: careful, from: 'step' };
        expect(onStep('person')).toEqual({ kind: 'one', outcome: fromStep });
        expect(onStep('agent')).toEqual({ kind: 'byStart', outside: restricted, otherwise: fromStep });
    });

    it('never guesses what was chosen on an Event trigger it could not open, unless all triggers share one choice', () => {
        const unread = { ...event, approvalProfileUnavailable: true };
        expect(reading([unread])).toEqual({ kind: 'varies' });
        expect(reading([unread], { approvalProfileId: careful, approvalProfileChosen: true }))
            .toEqual({ kind: 'byStart', outside: { profileId: careful, from: 'trigger' }, otherwise: nothing });
        // A profile the set only carries, without a person's choice, decides nothing for an outside start.
        expect(reading([watch], { approvalProfileId: careful })).toEqual({ kind: 'byStart', outside: restricted, otherwise: nothing });
    });
});
