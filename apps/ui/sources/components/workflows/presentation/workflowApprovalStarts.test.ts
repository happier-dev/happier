import { describe, expect, it } from 'vitest';
import { WORKFLOW_STEP_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { EMPTY_WORKFLOW_TRIGGER_DRAFT, editWorkflowTriggerDraft, saveWorkflowTriggerDraft } from '@/components/workflows/triggers/workflowTriggerDraft';

import { readWorkflowApprovalReading, readWorkflowApprovalStarts, type WorkflowApprovalStart } from './workflowApprovalStarts';

const runNow: WorkflowApprovalStart = {};
const asksFirst: WorkflowApprovalStart = { trigger: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID };
const careful = 'custom:careful';
const restricted = { profileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, from: 'trigger' };
const nothing = { profileId: undefined, from: 'none' };

describe('the approval profile a Workflow step really gets', () => {
    it('says nothing applies when a person can only run it by hand', () => {
        expect(readWorkflowApprovalReading({ starts: [runNow] })).toEqual({ kind: 'one', outcome: nothing });
    });

    it('separates a trigger that asks first from the starts that run by themselves', () => {
        expect(readWorkflowApprovalReading({ starts: [runNow, asksFirst, {}] }))
            .toEqual({ kind: 'byStart', outside: restricted, otherwise: nothing });
    });

    it('lets the workflow choice win over every start but one whose trigger asks first', () => {
        for (const workflow of [careful, null]) {
            expect(readWorkflowApprovalReading({ workflow, starts: [runNow, { trigger: null }] }))
                .toEqual({ kind: 'one', outcome: { profileId: workflow, from: 'workflow' } });
            expect(readWorkflowApprovalReading({ workflow, starts: [runNow, asksFirst] }))
                .toEqual({ kind: 'byStart', outside: restricted, otherwise: { profileId: workflow, from: 'workflow' } });
        }
        // Read only changes nothing at all, so it holds there too.
        expect(readWorkflowApprovalReading({ workflow: READ_ONLY_APPROVAL_PROFILE_ID, starts: [runNow, asksFirst] }))
            .toEqual({ kind: 'one', outcome: { profileId: READ_ONLY_APPROVAL_PROFILE_ID, from: 'workflow' } });
    });

    it('does not pick one answer when two triggers differ', () => {
        expect(readWorkflowApprovalReading({ starts: [runNow, asksFirst, { trigger: careful }] })).toEqual({ kind: 'varies' });
    });

    // Each case mirrors what the materializer applies to the same step (`materializeWorkflowAcceptedSnapshotV1.selection.test.ts`).
    it('gives a trigger choice to the work its Run starts, while an existing Session keeps its own profile', () => {
        const chosenOnTrigger = [runNow, { trigger: careful }];
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: true, starts: chosenOnTrigger })).toEqual({ kind: 'followsSession' });
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: true, starts: [asksFirst] })).toEqual({ kind: 'followsSession' });
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: false, starts: chosenOnTrigger }))
            .toEqual({ kind: 'byStart', outside: { profileId: careful, from: 'trigger' }, otherwise: nothing });
    });

    it('still applies a workflow choice inside an existing Session', () => {
        expect(readWorkflowApprovalReading({ writesIntoExistingSession: true, workflow: careful, starts: [runNow, asksFirst] }))
            .toEqual({ kind: 'one', outcome: { profileId: careful, from: 'workflow' } });
    });

    it('claims nothing about starts it could not read', () => {
        expect(readWorkflowApprovalReading({ starts: null })).toBeNull();
        // One of them may ask first, and that would hold against the workflow.
        expect(readWorkflowApprovalReading({ workflow: careful, starts: null })).toBeNull();
        expect(readWorkflowApprovalReading({ workflow: READ_ONLY_APPROVAL_PROFILE_ID, starts: null }))
            .toEqual({ kind: 'one', outcome: { profileId: READ_ONLY_APPROVAL_PROFILE_ID, from: 'workflow' } });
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

    it('counts Run now, schedules and triggers that ask first, and no trigger that is turned off or removed', () => {
        const asks = { ...watch, defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID };
        expect(readWorkflowApprovalReading({ starts: readWorkflowApprovalStarts(null, EMPTY_WORKFLOW_TRIGGER_DRAFT) })).toEqual({ kind: 'one', outcome: nothing });
        expect(reading([nightly])).toEqual({ kind: 'one', outcome: nothing });
        expect(reading([nightly, watch])).toEqual({ kind: 'one', outcome: nothing });
        expect(reading([nightly, asks])).toEqual({ kind: 'byStart', outside: restricted, otherwise: nothing });
        expect(reading([nightly, { ...asks, enabled: false }])).toEqual({ kind: 'one', outcome: nothing });
        expect(reading([asks], undefined, editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT,
            { kind: 'remove', triggerId: AutomationTriggerIdSchema.parse('watch') }))).toEqual({ kind: 'one', outcome: nothing });
    });

    it('keeps Events and a newly rearmed Before Action trigger out of a paused set’s starts after Save', async () => {
        const triggerId = AutomationTriggerIdSchema.parse('before');
        const paused = WorkflowTriggerSetV1Schema.parse({
            automationId: 'set-1', revision: 1, enabled: false, health: 'available',
            project: { machineId: 'machine-1', directory: '/src/happier' },
            triggers: [
                { ...event, eventRef: { pluginId: 'acme.forge', localId: 'pushed' }, sourceContractVersion: 1,
                    observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
                    defaultApprovalProfileId: careful },
                { ...row, id: triggerId, enabled: false, kind: 'action', phase: 'before', mode: 'wait',
                    onFailure: 'ask', actionIds: [...WORKFLOW_STEP_ACTION_IDS_V1.code] },
            ],
        });
        const draft = editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'update', triggerId, enabled: true });
        expect(readWorkflowApprovalStarts(paused, draft)).toEqual([runNow]);
        const unexpectedWrite = async () => { throw new Error('Only the Before Action trigger should be updated'); };
        const saved = await saveWorkflowTriggerDraft({
            workflow: '00000000-0000-4000-8000-000000000001', project: null, set: paused, draft,
            writer: {
                add: unexpectedWrite,
                remove: unexpectedWrite,
                update: async request => ({
                    set: { ...paused, revision: paused.revision + 1,
                        triggers: paused.triggers.map(trigger => trigger.id !== request.triggerId ? trigger
                            : { ...trigger, enabled: request.patch.enabled ?? trigger.enabled }) },
                }),
            },
        });
        expect(saved).toMatchObject({ kind: 'saved', set: { enabled: false, revision: 2 } });
        expect(saved.set?.triggers.find(trigger => trigger.id === triggerId)?.enabled).toBe(true);
        expect(readWorkflowApprovalStarts(saved.set, EMPTY_WORKFLOW_TRIGGER_DRAFT)).toEqual([runNow]);
    });

    it('reads the profile chosen on a pull request trigger, saved or just edited', () => {
        const chosen = { profileId: careful, from: 'trigger' };
        expect(reading([{ ...watch, defaultApprovalProfileId: careful }])).toEqual({ kind: 'byStart', outside: chosen, otherwise: nothing });
        expect(reading([watch], undefined, editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'update',
            triggerId: AutomationTriggerIdSchema.parse('watch'), trigger: { kind: 'prComment', pullRequest, defaultApprovalProfileId: careful } })))
            .toEqual({ kind: 'byStart', outside: chosen, otherwise: nothing });
    });

    it('reads the profile a saved Event trigger keeps, Account settings included', () => {
        expect(reading([event])).toEqual({ kind: 'one', outcome: nothing });
        expect(reading([{ ...event, defaultApprovalProfileId: careful }])).toEqual({ kind: 'byStart', outside: { profileId: careful, from: 'trigger' }, otherwise: nothing });
        expect(reading([{ ...event, defaultApprovalProfileId: null }])).toEqual({ kind: 'byStart', outside: { profileId: null, from: 'trigger' }, otherwise: nothing });
    });

    it('never guesses what was chosen on an Event trigger it could not open, unless all triggers ask first', () => {
        const unread = { ...event, approvalProfileUnavailable: true };
        expect(reading([unread])).toEqual({ kind: 'varies' });
        expect(reading([unread], { approvalProfileId: careful, approvalProfileChosen: true })).toEqual({ kind: 'varies' });
        expect(reading([unread], { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, approvalProfileChosen: true }))
            .toEqual({ kind: 'byStart', outside: restricted, otherwise: nothing });
    });
});
