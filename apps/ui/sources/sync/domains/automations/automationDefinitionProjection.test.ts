import { describe, expect, it } from 'vitest';
import {
    AutomationDefinitionListItemSchema,
    type AutomationDefinitionDetail,
    type AutomationDefinitionListItem,
} from '@happier-dev/protocol/automations/automationApiV3';
import {
    AutomationTriggerDetailSchema} from '@happier-dev/protocol/automations/automationTriggerProjectionV1';

import {
    applyAutomationDefinitionDetail,
    attachAutomationDefinitionDetail,
    createAutomationDefinitionFromDetail,
    createAutomationDefinitionSummary,
    hasMatchingAutomationDefinitionSummary,
    markAutomationDefinitionContentUnavailable,
} from './automationDefinitionProjection';

const timestamp = 1_786_257_600_000;

function scheduleTrigger(id: string, revision: number) {
    return AutomationTriggerDetailSchema.parse({
        id,
        revision,
        enabled: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        kind: 'schedule' as const,
        schedule: { kind: 'interval' as const, scheduleExpr: null, everyMs: 60_000, timezone: null },
        nextRunAt: timestamp + 60_000,
        triggerDefinitionEnvelope: null,
    });
}

function eventTrigger(id: string, revision: number) {
    return AutomationTriggerDetailSchema.parse({
        id,
        revision,
        enabled: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        kind: 'pluginEvent' as const,
        eventRef: { pluginId: 'example.github', localId: 'push' },
        sourceSelectorId: '22222222-2222-4222-8222-222222222222',
        sourceContractVersion: 1,
        observation: {
            kind: 'checkpointedPull' as const,
            watcher: null,
        },
        sourceStatus: null,
        sourceCatalogStatus: null,
        triggerDefinitionEnvelope: 'opaque-event-definition',
    });
}

function detail(overrides: Partial<AutomationDefinitionDetail> = {}): AutomationDefinitionDetail {
    return {
        id: 'automation-1',
        name: 'Review work',
        description: null,
        enabled: true,
        targetType: 'existingSession',
        existingSessionId: 'session-1',
        templateVersion: 4,
        lastRunAt: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        assignments: [],
        triggers: [
            scheduleTrigger('11111111-1111-4111-8111-111111111111', 2),
            eventTrigger('33333333-3333-4333-8333-333333333333', 7),
        ],
        executionRecipe: {
            v: 1,
            templateVersion: 4,
            template: { t: 'plain', v: { v: 1, prompt: 'Review the current work.' } },
            triggerEvidence: null,
            target: { kind: 'existingSession', sessionId: 'session-1' },
        },
        ...overrides,
    };
}

function summary(value: AutomationDefinitionDetail): AutomationDefinitionListItem {
    const {
        executionRecipe: _executionRecipe,
        templateCiphertext: _templateCiphertext,
        triggers,
        ...publicDefinition
    } = value;
    return AutomationDefinitionListItemSchema.parse({
        ...publicDefinition,
        triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...trigger }) => trigger),
    });
}

describe('Automation definition projection', () => {
    it('correlates the complete plural trigger set by exact identity and revision without choosing a first row', () => {
        const current = detail();
        expect(hasMatchingAutomationDefinitionSummary(current, {
            ...current,
            triggers: [...current.triggers].reverse(),
        })).toBe(true);
        expect(hasMatchingAutomationDefinitionSummary(current, {
            ...current,
            triggers: current.triggers.map((trigger, index) => (
                index === 1 ? { ...trigger, revision: trigger.revision + 1 } : trigger
            )),
        })).toBe(false);
        expect(hasMatchingAutomationDefinitionSummary(current, { ...current, triggers: [] })).toBe(false);
    });

    it('keeps private recipe and Event definition content direct-detail-only', () => {
        const current = detail();
        const projected = createAutomationDefinitionFromDetail(current);
        const publicSummary = createAutomationDefinitionSummary(summary(current));

        expect(publicSummary.detail).toEqual({ kind: 'unloaded', templateVersion: 4 });
        expect(publicSummary).not.toHaveProperty('executionRecipe');
        expect(projected.triggers.every((trigger) => !('triggerDefinitionEnvelope' in trigger))).toBe(true);
        expect(projected.detail).toEqual({ kind: 'available', templateVersion: 4, value: current });
        expect(projected.linkedExistingSessionId).toBe('session-1');
    });

    it('attaches only an exact summary/detail pair and preserves unavailable currentness', () => {
        const current = detail();
        const publicSummary = createAutomationDefinitionSummary(summary(current));

        expect(attachAutomationDefinitionDetail(publicSummary, current)?.detail.kind).toBe('available');
        expect(attachAutomationDefinitionDetail(publicSummary, detail({
            triggers: [scheduleTrigger('11111111-1111-4111-8111-111111111111', 3)],
        }))).toBeNull();

        const unavailable = markAutomationDefinitionContentUnavailable(publicSummary);
        expect(applyAutomationDefinitionDetail(unavailable, current)).toBe(unavailable);
        expect(applyAutomationDefinitionDetail(unavailable, current, { replaceEqualRevision: true }).detail.kind)
            .toBe('available');
    });

    it.each([
        { kind: 'sessionLifecycle', sourceSessionId: 'session-1', events: ['parentTurnFailed'], policy: { kind: 'nextMatches', count: 3 }, remainingOccurrences: 2,
            status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: 'opaque-session-definition' },
        { kind: 'prComment', sourceSessionId: 'session-1', triggerDefinitionEnvelope: 'opaque-comment-definition' },
        { kind: 'ciFailed', sourceSessionId: 'session-1', triggerDefinitionEnvelope: 'opaque-check-definition' },
        { kind: 'runLifecycle', source: { kind: 'workflow_run', runId: 'run-1' }, condition: 'terminal', remainingOccurrences: 1, status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: null },
        { kind: 'action', phase: 'after', actionIds: ['session.stop'], triggerDefinitionEnvelope: 'opaque-action-definition' },
        { kind: 'action', consentFor: { automationId: 'automation-2', triggerId: '44444444-4444-4444-8444-444444444444' },
            consentedWorkflowRevision: 1, triggerDefinitionEnvelope: null },
    ])('keeps the opened details of a $kind start when the list is read again', (configuration) => {
        const current = detail({ triggers: [AutomationTriggerDetailSchema.parse({
            id: '11111111-1111-4111-8111-111111111111', revision: 2, enabled: true, createdAt: timestamp, updatedAt: timestamp,
            ...configuration,
        })] });

        expect(attachAutomationDefinitionDetail(createAutomationDefinitionSummary(summary(current)), current)?.detail)
            .toEqual({ kind: 'available', templateVersion: 4, value: current });
    });

    it('accepts zero triggers as a complete current definition', () => {
        const manualOnly = detail({ triggers: [] });
        const projected = createAutomationDefinitionFromDetail(manualOnly);

        expect(projected.triggers).toEqual([]);
        expect(projected.detail.kind).toBe('available');
    });
});
