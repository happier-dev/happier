import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    AutomationEventSourceStatusV1Schema,
} from '@happier-dev/protocol/automations/automationEventSourceStatusV1';
import {
    AutomationOccurrenceKeyV1Schema} from '@happier-dev/protocol/automations/automationOccurrenceV1';
import {
    AutomationRunCauseSchema} from '@happier-dev/protocol/automations/run-cause';
import {
    AutomationRunStateV3Schema} from '@happier-dev/protocol/automations/automationRunStateV3';
import {
    AutomationTriggerListItemSchema,
} from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { resolveActionTitle } from '@/text/actionTitles';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import {
    formatAutomationNextRun,
    formatAutomationRunCauseLabel,
    formatAutomationRunStateLabel,
    formatAutomationScheduleLabel,
    formatAutomationSourceStatusWarning,
    formatAutomationTriggerLabel,
    formatAutomationTriggerObservationWarning,
    formatAutomationTriggerStatusLabel,
} from './automationListFormatting';

afterEach(() => {
    setPreferredLanguageFromSettings(null);
    vi.restoreAllMocks();
});

describe('formatAutomationTriggerLabel', () => {
    const sourceSelectorId = '11111111-1111-4111-8111-111111111111';

    it('retains the exact one-time schedule and distinguishes done from a paused pending occurrence', () => {
        const trigger = AutomationTriggerListItemSchema.parse({ id: 'once', revision: 1, enabled: true,
            createdAt: 1, updatedAt: 1, kind: 'schedule', nextRunAt: null, remainingOccurrences: 0,
            schedule: { kind: 'once', scheduledAt: new Date(2030, 10, 11, 9, 15).getTime() } });
        if (trigger.kind !== 'schedule') throw new Error('Expected a schedule trigger');
        expect(formatAutomationTriggerLabel(trigger)).toContain('2030');
        // 07 §2.3: Completed is the settled status vocabulary on every trigger surface.
        expect(formatAutomationTriggerStatusLabel(trigger)).toBe(t('workflows.runState.succeeded'));
        expect(formatAutomationTriggerStatusLabel({ ...trigger, enabled: false, remainingOccurrences: 1 })).toBe(t('automations.detail.status.paused'));
        expect(formatAutomationRunStateLabel({ state: 'missed' })).toBe(t('automations.detail.runMeta.state.missed'));
    });

    it('distinguishes PR and Run conditions without exposing private source configuration', () => {
        const base = { id: 'trigger-1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1 };
        const labels = [
            { ...base, kind: 'prComment', sourceSessionId: 'private-session' },
            { ...base, kind: 'ciFailed', sourceSessionId: 'private-session' },
            ...(['terminal', 'needs_attention'] as const).map(condition => ({
                ...base, kind: 'runLifecycle', source: { kind: 'workflow_run', runId: 'private-run' },
                condition, remainingOccurrences: 1, status: { state: 'waiting', runId: null },
            })),
        ].map(value => formatAutomationTriggerLabel(AutomationTriggerListItemSchema.parse(value)));
        for (const label of labels) {
            expect(label).toEqual(expect.any(String));
            expect(label.length).toBeGreaterThan(0);
            expect(label).not.toContain('private-');
        }
        expect(new Set(labels).size).toBe(labels.length);
    });

    it('names an Action trigger', () => {
        const trigger = AutomationTriggerListItemSchema.parse({ id: 'trigger-1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
            kind: 'action', phase: 'after', actionIds: ['scm.commit.create'] });
        expect(formatAutomationTriggerLabel(trigger)).toContain(resolveActionTitle('scm.commit.create', findActionSpec('scm.commit.create') ?? null));
    });

    it('names an offline Plugin Event from its retained declaration without reading private source content', () => {
        const trigger = AutomationTriggerListItemSchema.parse({
            id: 'trigger-event-1',
            revision: 3,
            enabled: true,
            createdAt: 1,
            updatedAt: 2,
            kind: 'pluginEvent',
            eventRef: { pluginId: 'happier.scm.github', localId: 'pull-request-opened-v1' },
            sourceSelectorId,
            sourceContractVersion: 1,
            observation: { kind: 'checkpointedPull', watcher: null },
            sourceStatus: null,
            sourceCatalogStatus: null,
        });
        expect(formatAutomationTriggerLabel(trigger)).toBe('When pull request opened');
        expect(formatAutomationTriggerStatusLabel(trigger)).toBe('Waiting for the first report');
    });

    it('formats trigger and next-run labels through the active locale', async () => {
        setPreferredLanguageFromSettings('es');
        await preloadTranslations();
        vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function () { return { format: () => 'fecha-localizada' }; } as unknown as typeof Intl.DateTimeFormat);
        vi.spyOn(Date.prototype, 'toLocaleString').mockReturnValue('fecha-localizada');

        const interval = { kind: 'interval', everyMs: 15 * 60_000, scheduleExpr: null, timezone: null } as const;
        expect(formatAutomationScheduleLabel({ schedule: interval })).toBe(formatTriggerSummary({ kind: 'schedule', schedule: interval }));
        const schedule = { kind: 'cron', everyMs: null, scheduleExpr: '0 9 * * 1', timezone: 'Europe/Madrid' } as const;
        const trigger = { kind: 'schedule', schedule } as const;
        expect(formatAutomationScheduleLabel({ schedule })).toBe(`${formatTriggerSummary(trigger)} · Europe/Madrid`);
        expect(formatAutomationScheduleLabel({ schedule })).not.toContain(schedule.scheduleExpr);
        expect(formatAutomationTriggerLabel(AutomationTriggerListItemSchema.parse({
            id: 'trigger-event-1',
            revision: 3,
            enabled: true,
            createdAt: 1,
            updatedAt: 2,
            kind: 'pluginEvent',
            eventRef: { pluginId: 'happier.scm.github', localId: 'event9-v1' },
            sourceSelectorId,
            sourceContractVersion: 1,
            observation: { kind: 'checkpointedPull', watcher: null },
            sourceStatus: null,
            sourceCatalogStatus: null,
        }))).toBe(t('workflows.triggers.kind.pluginEvent'));
        expect(formatAutomationNextRun(null)).toBe('Sin próxima ejecución');
        expect(formatAutomationNextRun(1_700_000_000_000)).toBe('Próxima: fecha-localizada');
    });

    it('presents each lifecycle trigger from its selected Events, policy, and canonical status', () => {
        const lifecycleTrigger = AutomationTriggerListItemSchema.parse({
            id: 'turn-trigger-1',
            revision: 1,
            enabled: true,
            createdAt: 1,
            updatedAt: 1,
            kind: 'sessionLifecycle',
            sourceSessionId: 'session-1',
            events: ['parentTurnFailed', 'userActionRequired'],
            policy: { kind: 'nextMatches', count: 3 },
            remainingOccurrences: 2,
            status: { state: 'sourceCancelled', runId: null },
        });
        if (lifecycleTrigger.kind !== 'sessionLifecycle') throw new Error('expected lifecycle trigger fixture');
        expect(formatAutomationTriggerLabel(lifecycleTrigger, 'Release review'))
            .toBe('Turn failed · Needs your attention · Next matching events · 3 · Release review');
        expect(formatAutomationTriggerLabel(lifecycleTrigger))
            .toBe('Turn failed · Needs your attention · Next matching events · 3 · Source session');
        expect(formatAutomationTriggerStatusLabel(lifecycleTrigger)).toBe('Source turn cancelled');
        expect(formatAutomationTriggerStatusLabel(lifecycleTrigger, false)).toBe('Source turn cancelled');

        expect(formatAutomationTriggerStatusLabel(AutomationTriggerListItemSchema.parse({
            id: 'event-trigger-1',
            revision: 1,
            enabled: true,
            createdAt: 1,
            updatedAt: 1,
            kind: 'pluginEvent',
            eventRef: { pluginId: 'happier.scm.github', localId: 'push-v1' },
            sourceSelectorId,
            sourceContractVersion: 1,
            observation: { kind: 'checkpointedPull', watcher: null },
            sourceStatus: {
                automationId: 'automation-1',
                triggerId: 'event-trigger-1',
                triggerRevision: 1,
                eventRef: { pluginId: 'happier.scm.github', localId: 'push-v1' },
                sourceSelectorId,
                reporterMaterializationRef: {
                    machineId: 'machine-1',
                    materializationId: 'materialization-1',
                    pluginId: 'happier.scm.github',
                },
                reporterSourceCustody: { kind: "development", registeredRootId: 'generation-1' },
                state: 'backingOff',
                code: 'rateLimited',
                observedCount: 2,
                admittedCount: 1,
                skippedCount: 1,
                lastObservedAt: 10,
                lastDispositionAt: 10,
                nextRetryAt: 20,
                revision: 1,
            },
            sourceCatalogStatus: null,
        }))).toBe('Waiting to retry');
    });

    it('shows a saved deployment Event needs setup even while the Automation is paused', () => {
        const trigger = AutomationTriggerListItemSchema.parse({
            id: 'moved-event', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'pluginEvent',
            eventRef: { pluginId: 'happier.deployments', localId: 'deployment-succeeded' }, sourceSelectorId,
            sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: null },
            sourceStatus: null, sourceCatalogStatus: null, sourceSetupRequired: 'deploymentControllerChanged',
        });
        expect(formatAutomationTriggerStatusLabel(trigger)).toBe(t('settingsPlugins.eventAutomationComposer.sourceStatusState.attention'));
        expect(formatAutomationTriggerObservationWarning(trigger, false))
            .toBe(t('settingsPlugins.eventAutomationComposer.sourceStatusCode.deploymentControllerChanged'));
    });

    it('presents Deployment refusal codes in source status warnings using canonical Deployment refusal copy (H3)', () => {
        const makeStatus = (state: 'attention' | 'backingOff', code: string) => AutomationEventSourceStatusV1Schema.parse({
            automationId: 'automation-1',
            triggerId: 'event-trigger-1',
            triggerRevision: 1,
            eventRef: { pluginId: 'happier.scm.github', localId: 'pull-request-lifecycle-v1' },
            sourceSelectorId,
            reporterMaterializationRef: {
                machineId: 'machine-1',
                materializationId: 'materialization-1',
                pluginId: 'happier.scm.github',
            },
            reporterSourceCustody: { kind: 'development' as const, registeredRootId: 'generation-1' },
            state,
            code,
            observedCount: 0,
            admittedCount: 0,
            skippedCount: 0,
            lastObservedAt: null,
            lastDispositionAt: null,
            nextRetryAt: null,
            revision: 1,
        });

        expect(formatAutomationSourceStatusWarning(makeStatus('attention', 'deployment_access_denied')))
            .toBe(`${t('settingsPlugins.eventAutomationComposer.sourceStatusState.attention')} · ${readDeploymentRefusalRecoveryV1('deployment_access_denied')!.remedy}`);
        expect(formatAutomationSourceStatusWarning(makeStatus('backingOff', 'deployment_unavailable')))
            .toBe(`${t('settingsPlugins.eventAutomationComposer.sourceStatusState.backingOff')} · ${readDeploymentRefusalRecoveryV1('deployment_unavailable')!.remedy}`);
        expect(formatAutomationSourceStatusWarning(makeStatus('backingOff', 'deployment_content_unavailable')))
            .toBe(`${t('settingsPlugins.eventAutomationComposer.sourceStatusState.backingOff')} · ${readDeploymentRefusalRecoveryV1('deployment_content_unavailable')!.remedy}`);
        expect(formatAutomationSourceStatusWarning(makeStatus('attention', 'machine_deleted')))
            .toBe(`${t('settingsPlugins.eventAutomationComposer.sourceStatusState.attention')} · The computer it uses is gone. Choose another one.`);
        expect(formatAutomationSourceStatusWarning(makeStatus('backingOff', 'unknown_unmapped_code')))
            .toBe(t('settingsPlugins.eventAutomationComposer.sourceStatusState.backingOff'));
    });
});

describe('immutable Run cause presentation', () => {
    const occurrenceKey = AutomationOccurrenceKeyV1Schema.parse('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    const retiredLifecycleCause = AutomationRunCauseSchema.parse({
        kind: 'trigger',
        triggerId: 'retired-turn-trigger',
        triggerRevision: 7,
        triggerKind: 'sessionLifecycle',
        occurrenceKey,
        occurredAt: 90,
        evidence: {
            event: 'parentTurnCompleted',
            sourceSessionId: 'session-1',
            sourceTurnId: 'turn-9',
            policy: { kind: 'currentTurn' },
        },
    });

    it('keeps a retired trigger cause renderable after its mutable row is removed', () => {
        expect(formatAutomationRunCauseLabel(retiredLifecycleCause))
            .toBe('Turn completed successfully · Current turn only');
        expect(formatAutomationRunCauseLabel(AutomationRunCauseSchema.parse({
            kind: 'trigger',
            triggerId: 'retired-event-trigger',
            triggerRevision: 4,
            triggerKind: 'pluginEvent',
            occurrenceKey,
            occurredAt: 100,
            evidence: {
                eventRef: { pluginId: 'happier.scm.github', localId: 'pull-request-opened-v1' },
                sourceSelectorId: '11111111-1111-4111-8111-111111111111',
            },
        }))).toMatch(/\bPull request opened\b/i);
    });

    it('names the pull request a Conversation start opened, and only the Conversation without its evidence', () => {
        const cause = AutomationRunCauseSchema.parse({ kind: 'conversation', triggerId: 'pr-comment-trigger', occurrenceKey, occurredAt: 100 });
        const conversationTrigger = { triggerKind: 'prComment' as const, pullRequest: { repository: 'acme/widgets', number: 7 } };
        expect(formatAutomationRunCauseLabel(cause, { conversationTrigger }))
            .toBe(formatTriggerSummary({ kind: 'prComment', pullRequest: conversationTrigger.pullRequest }));
        expect(formatAutomationRunCauseLabel(cause, { conversationTrigger })).toContain('acme/widgets #7');
        expect(formatAutomationRunCauseLabel(cause)).toBe(t('automations.detail.runMeta.cause.conversation'));
        expect(formatAutomationRunCauseLabel(cause, { conversationTrigger: null })).toBe(t('automations.detail.runMeta.cause.conversation'));
    });

    it.each(['before', 'after'] as const)('names an immutable %s Action cause without inventing its wait policy', phase => {
        // QA-LIVE/repodev-d14-check-run.json: this evidence retains no authored mode/onFailure.
        const cause = AutomationRunCauseSchema.parse({
            kind: 'trigger', triggerId: 'retired-action-trigger', triggerRevision: 0,
            triggerKind: 'action', occurrenceKey, occurredAt: 1794959086630,
            evidence: { actionId: 'deployments.deploy', requestId: 'request-1', phase,
                machineId: 'machine-1', ...(phase === 'after' ? { status: 'succeeded' } : {}) },
        });
        const action = resolveActionTitle('deployments.deploy', findActionSpec('deployments.deploy') ?? null);
        expect(formatAutomationRunCauseLabel(cause)).toBe(t(phase === 'before'
            ? 'workflows.triggers.link.beforeAction' : 'workflows.triggers.link.afterAction', { action }));
    });

    it.each(['terminal', 'needs_attention'] as const)('names an immutable source Run %s cause from its accepted condition', condition => {
        // QA-B/design-run-ended-child-detail.json: Run provenance is not a Session turn event.
        const cause = AutomationRunCauseSchema.parse({
            kind: 'trigger', triggerId: 'retired-run-trigger', triggerRevision: 0,
            triggerKind: 'runLifecycle', occurrenceKey, occurredAt: 1794930318129,
            evidence: { source: { kind: 'workflow_run', runId: 'source-run-1' }, condition, sourceRevision: 12 },
        });
        expect(formatAutomationRunCauseLabel(cause)).toBe(t(condition === 'terminal'
            ? 'workflows.triggers.kind.runEnds' : 'workflows.triggers.kind.runNeedsYou'));
    });
});

describe('formatAutomationRunStateLabel', () => {
    it.each(['interrupted', 'waiting_for_review'] as const)('presents the canonical Workflow %s state instead of retained running', (workflowRunState) => {
        expect(formatAutomationRunStateLabel({ state: 'running', workflowRunState }))
            .not.toBe(formatAutomationRunStateLabel({ state: 'running' }));
        expect(formatAutomationRunStateLabel({ state: 'running', workflowRunState }))
            .toBe(workflowRunState === 'interrupted' ? 'Interrupted' : 'Waiting for your review');
    });

    it('gives every canonical Run state a product label instead of the raw state token', () => {
        const labels = AutomationRunStateV3Schema.options.map((state) => ({
            state,
            label: formatAutomationRunStateLabel({ state }),
        }));

        expect(labels).toEqual([
            { state: 'queued', label: 'Queued' },
            { state: 'claimed', label: 'Claimed' },
            { state: 'running', label: 'Running' },
            { state: 'succeeded', label: 'Succeeded' },
            { state: 'failed', label: 'Failed' },
            { state: 'cancelled', label: 'Cancelled' },
            { state: 'expired', label: 'Expired' },
            { state: 'dispatch_failed', label: 'Dispatch failed' },
            { state: 'skipped', label: 'Skipped' },
            { state: 'missed', label: 'Missed' },
            { state: 'outcome_uncertain', label: 'Outcome uncertain' },
        ]);
        for (const { state, label } of labels) {
            expect(label).not.toBe(state);
            expect(label).not.toBe(state.toUpperCase());
            expect(label).not.toMatch(/^automations\./u);
        }
    });

    it('resolves every Run state through the active locale', async () => {
        setPreferredLanguageFromSettings('es');
        await preloadTranslations();

        const labels = AutomationRunStateV3Schema.options.map((state) => formatAutomationRunStateLabel({ state }));

        expect(labels).toEqual([
            'En cola',
            'Reclamada',
            'En curso',
            'Correcta',
            'Fallida',
            'Cancelada',
            'Caducada',
            'Envío fallido',
            'Omitida',
            'Perdida',
            'Resultado incierto',
        ]);
    });
});
