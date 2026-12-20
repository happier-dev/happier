import { describe, expect, it } from 'vitest';
import { AutomationDefinitionListItemSchema, AutomationV3RunListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import type { AutomationDefinition, AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';

import {
    automationRunStatusTone,
    automationRunTone,
    projectLatestAutomationRuns,
} from './latestAutomationRuns';

function automation(id: string, lastRunAt: number | null, name = id): AutomationDefinition {
    return createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
        id,
        name,
        description: null,
        enabled: true,
        triggers: [],
        targetType: 'newSession',
        existingSessionId: null,
        templateVersion: 1,
        lastRunAt,
        createdAt: 1,
        updatedAt: 1,
        assignments: [],
    }));
}

function run(id: string, automationId: string, at: number, state: AutomationDefinitionRun['state'] = 'succeeded'): AutomationDefinitionRun {
    return AutomationV3RunListItemSchema.parse({
        id,
        automationId,
        revision: 1,
        triggerId: null,
        triggerRetired: false,
        state,
        cause: { kind: 'manual', invokedAt: at },
        dueAt: at,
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
        createdAt: at,
        updatedAt: at,
    });
}

describe('latest Automation runs', () => {
    it.each(['interrupted', 'waiting_for_review'] as const)('keeps a Workflow %s Run out of active motion', (workflowRunState) => {
        const rows = projectLatestAutomationRuns({
            automations: [automation('triage', 900)],
            runs: [{ ...run('held', 'triage', 900, 'running'), workflowRunState }],
            count: 1,
        });
        expect(rows[0]?.tone).toBe('attention');
    });

    it('interleaves Runs of several Automations newest first, repeating an Automation when it ran twice', () => {
        const automations = [automation('triage', 900, 'Morning triage'), automation('deps', 800, 'Nightly deps')];
        const rows = projectLatestAutomationRuns({
            automations,
            runs: [
                { ...run('d-now', 'deps', 950, 'running'), cause: { kind: 'manual', invokedAt: 25 } },
                run('t-today', 'triage', 900),
                run('t-yesterday', 'triage', 100),
                run('d-old', 'deps', 50, 'failed'),
            ],
            count: 3,
        });
        expect(rows.map(row => row.at)).toEqual([950, 900, 100]);
        expect(rows.map((row) => [row.run.id, row.automationName, row.tone])).toEqual([
            ['d-now', 'Nightly deps', 'active'],
            ['t-today', 'Morning triage', 'succeeded'],
            ['t-yesterday', 'Morning triage', 'succeeded'],
        ]);
    });

    it('retains a visible Run whose Automation definition page was not loaded', () => {
        const rows = projectLatestAutomationRuns({
            automations: [automation('kept', 10)],
            runs: [run('unresolved-run', 'automation-on-a-later-page', 999), run('kept-run', 'kept', 10)],
            count: 4,
        });
        expect(rows.map((row) => row.run.id)).toEqual(['unresolved-run', 'kept-run']);
    });

    it('names a trigger-set Workflow by what it runs, as the Library does, never by its storage label', async () => {
        const { WORKFLOW_TRIGGER_SET_STORAGE_NAME } = await import('@happier-dev/protocol/workflows/workflowStepLabel');
        const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const { t } = await import('@/text');
        const held = WorkflowTriggerSetV1Schema.parse({ automationId: 'held', revision: 1, enabled: true, health: 'available', triggers: [],
            target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [
                { kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
                    input: { message: { kind: 'literal', value: 'The nightly build finished' } } },
            ] } } });
        const rows = projectLatestAutomationRuns({
            automations: [automation('held', 10, WORKFLOW_TRIGGER_SET_STORAGE_NAME), automation('unread', 10, WORKFLOW_TRIGGER_SET_STORAGE_NAME),
                automation('named', 10, 'Morning triage')],
            triggerSets: new Map([[held.automationId, held]]),
            runs: [run('held-run', 'held', 30), run('unread-run', 'unread', 20), run('named-run', 'named', 10)],
            count: 3,
        });
        expect(rows.map(row => row.automationName)).toEqual([
            t('workflows.triggers.then.notifyMe'), t('workflows.destination.display.workflow'), 'Morning triage',
        ]);
    });

    it('reads every state the Protocol publishes as one of the glance tones, as the shared work status vocabulary does', () => {
        expect(automationRunTone('queued')).toBe('active');
        expect(automationRunTone('succeeded')).toBe('succeeded');
        expect(automationRunTone('dispatch_failed')).toBe('failed');
        expect(automationRunTone('failed')).toBe('failed');
        // A Run the person should look at (it may or may not have happened) is attention, never failure.
        expect(automationRunTone('outcome_uncertain')).toBe('attention');
        expect(automationRunTone('expired')).toBe('attention');
        expect(automationRunTone('missed')).toBe('attention');
        expect(automationRunTone('skipped')).toBe('neutral');
        expect(automationRunTone('cancelled')).toBe('neutral');
    });

    it('colours a glance tone only where the person must look: failure is danger, attention is attention, the rest is quiet', () => {
        expect(automationRunStatusTone('succeeded')).toBe('neutral');
        expect(automationRunStatusTone('active')).toBe('neutral');
        expect(automationRunStatusTone('neutral')).toBe('neutral');
        expect(automationRunStatusTone('failed')).toBe('danger');
        expect(automationRunStatusTone('attention')).toBe('attention');
    });
});
