import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { AutomationDefinitionListItemSchema, AutomationV3RunListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import type { AutomationDefinition, AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';

import {
    automationRunStatusTone,
    automationRunTone,
    projectLatestAutomationRuns,
    resolveNextRunToday,
    summarizeLatestAutomationRuns,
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
    it('projects elapsed duration only from observed start and finish times', () => {
        const rows = projectLatestAutomationRuns({
            automations: [],
            runs: [
                { ...run('done', 'triage', 100), startedAt: 200, finishedAt: 320 },
                { ...run('active', 'triage', 100, 'running'), startedAt: 220 },
                { ...run('unknown', 'triage', 100), finishedAt: 320 },
                { ...run('inverted', 'triage', 100), startedAt: 320, finishedAt: 200 },
            ],
            count: 4,
        });
        expect(rows.map(({ startedAt, durationMs }) => [startedAt, durationMs])).toEqual([
            [200, 120], [220, null], [null, null], [320, null],
        ]);
    });

    it('counts this window’s runs started inside the local calendar day and falls back to recent when a start is unknown', () => {
        const now = new Date(2026, 8, 29, 0, 30).getTime();
        const start = new Date(2026, 8, 29).getTime();
        const known = projectLatestAutomationRuns({
            automations: [],
            runs: [
                { ...run('earlier-day', 'triage', start - 60), startedAt: start - 1, finishedAt: start + 599 },
                { ...run('on-boundary', 'triage', start - 100), startedAt: start, finishedAt: start + 200 },
                { ...run('later', 'triage', start + 800, 'failed'), startedAt: start + 900, finishedAt: start + 1_000 },
            ],
            count: 4,
        });
        const unknown = projectLatestAutomationRuns({ automations: [], runs: [run('unknown', 'triage', start + 700)], count: 1 });
        expect(summarizeLatestAutomationRuns(known, now, true)).toEqual({
            period: 'today', succeededCount: 1, runCount: 2, longestDurationMs: 200, sinceMs: start, untilMs: new Date(2026, 8, 30).getTime(),
        });
        expect(summarizeLatestAutomationRuns([...known, ...unknown], now, true)).toEqual({
            period: 'recent', succeededCount: 3, runCount: 4, longestDurationMs: 600, sinceMs: start - 1, untilMs: null,
        });
    });

    it.each([
        ['spring', '2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z'],
        ['fall', '2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z'],
    ])('uses both local midnights on the %s clock-change day', (_season, start, end) => {
        vi.stubEnv('TZ', 'America/New_York');
        onTestFinished(() => { vi.unstubAllEnvs(); });
        const first = Date.parse(start);
        const tomorrow = Date.parse(end);
        const beforeChange = first + 30 * 60_000;
        const afterChange = first + 12 * 60 * 60_000;
        const projected = projectLatestAutomationRuns({
            automations: [],
            runs: [first - 1, first, tomorrow - 1, tomorrow].map((at, index) => ({
                ...run(`boundary-${index}`, 'triage', at), startedAt: at,
            })),
            count: 4,
        });
        expect.soft(summarizeLatestAutomationRuns(projected, afterChange, true))
            .toMatchObject({ period: 'today', sinceMs: first, untilMs: tomorrow, runCount: 2 });
        const schedule = (nextRunAt: number) => ({ enabled: true, triggers: [{ kind: 'schedule', enabled: true, nextRunAt }] });
        expect.soft(resolveNextRunToday([schedule(tomorrow - 1)], beforeChange)).toBe(tomorrow - 1);
        expect.soft(resolveNextRunToday([schedule(tomorrow)], beforeChange)).toBeNull();
    });

    it('keeps a full page recent even when an older start was visible in the creation-ordered window', () => {
        const now = new Date(2026, 8, 29, 12).getTime();
        const dayStart = new Date(2026, 8, 29).getTime();
        // The server's page is the newest four: a fifth Run today, which failed, is outside it.
        const page = (starts: readonly number[]) => projectLatestAutomationRuns({
            automations: [],
            runs: starts.map((at, index) => ({ ...run(`run-${index}`, 'triage', at), startedAt: at, finishedAt: at + 60_000 })),
            count: 4,
        });
        const busy = page([now - 60_000, now - 120_000, now - 180_000, now - 240_000]);
        expect(summarizeLatestAutomationRuns(busy, now, false)).toMatchObject({ period: 'recent', succeededCount: 4, runCount: 4, sinceMs: now - 240_000 });
        // A late start on an older-created Run can be outside this page, even though a visible Run started yesterday.
        const mixedStarts = page([now - 60_000, now - 120_000, now - 180_000, dayStart - 1]);
        expect(summarizeLatestAutomationRuns(mixedStarts, now, false)).toMatchObject({ period: 'recent', runCount: 4, sinceMs: dayStart - 1 });
        expect(summarizeLatestAutomationRuns(mixedStarts, now, true)).toMatchObject({ period: 'today', runCount: 3, sinceMs: dayStart });
    });

    it('keeps running, paused and review-pending Runs out of the outcome totals', () => {
        const now = new Date(2026, 8, 29, 12).getTime();
        const rows = projectLatestAutomationRuns({
            automations: [],
            runs: [
                { ...run('going', 'triage', now - 120, 'running'), startedAt: now - 100 },
                { ...run('paused', 'triage', now - 250, 'running'), startedAt: now - 200, workflowRunState: 'paused' },
                { ...run('review', 'triage', now - 350, 'running'), startedAt: now - 300, workflowRunState: 'waiting_for_review' },
                { ...run('done', 'triage', now - 900), startedAt: now - 800, finishedAt: now - 500 },
            ],
            count: 4,
        });
        expect(summarizeLatestAutomationRuns(rows, now, true)).toEqual({
            period: 'today', succeededCount: 1, runCount: 1, longestDurationMs: 300, sinceMs: new Date(2026, 8, 29).getTime(), untilMs: new Date(2026, 8, 30).getTime(),
        });
    });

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
