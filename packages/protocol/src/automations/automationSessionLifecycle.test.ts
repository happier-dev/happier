import { describe, expect, it } from 'vitest';

import {
  AUTOMATION_SESSION_LIFECYCLE_ATTENTION_KINDS_V1,
  AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1,
  AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1,
  AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1,
  AutomationSessionLifecycleConfigurationSchema,
  AutomationSessionLifecycleEventSchema,
  AutomationSessionLifecycleFactsSchema,
  projectAutomationSessionLifecycleStructuralConfiguration,
  projectAutomationSessionLifecycleLaunchProfileId,
  matchesAutomationSessionLifecycleFilter,
} from './automationSessionLifecycle.js';
import {
  AutomationSessionLifecycleOccurrenceEvidenceV1Schema,
  deriveAutomationOccurrenceKeyV1,
} from './automationOccurrenceV1.js';
import { AutomationRunCauseSchema } from './automationRunCause.js';
import { SESSION_LIFECYCLE_U2_STARTER_TEMPLATES_V1 } from '../workflows/builtins/sessionLifecycleU2Templates.js';

describe('Session lifecycle habit filters', () => {
  it('keeps authored profile selection private and projects one matching filter', () => {
    const filter = { v: 1, all: [
      { field: '/launchProfileId', op: 'in', values: ['profile-a', 'profile-b'] },
      { field: '/changedFiles', op: 'eq', value: true },
    ] };
    const authored = AutomationSessionLifecycleConfigurationSchema.parse({
      events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' }, filter,
    });
    expect(authored).toMatchObject({ filter });
    const projected = projectAutomationSessionLifecycleStructuralConfiguration(authored);
    expect(projected).toHaveProperty('filter');
    expect(JSON.stringify(projected)).not.toContain('profile-a');
    expect(JSON.stringify(projected)).not.toContain('profile-b');
    expect(matchesAutomationSessionLifecycleFilter(projected.filter, {
      launchProfileId: projectAutomationSessionLifecycleLaunchProfileId('profile-b'), changedFiles: true,
    })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(projected.filter, {
      launchProfileId: projectAutomationSessionLifecycleLaunchProfileId('profile-c'), changedFiles: true,
    })).toBe(false);
  });

  it('never treats missing or unavailable file evidence as a clean turn', () => {
    const filter = AutomationSessionLifecycleConfigurationSchema.parse({
      events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' },
      filter: { v: 1, all: [{ field: '/changedFiles', op: 'eq', value: false }] },
    }).filter;
    expect(matchesAutomationSessionLifecycleFilter(filter, undefined)).toBe(false);
    expect(matchesAutomationSessionLifecycleFilter(filter, { changedFiles: null })).toBe(false);
    expect(matchesAutomationSessionLifecycleFilter(filter, { changedFiles: false })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(undefined, undefined)).toBe(true);
  });

  it('filters userActionRequired occurrences by content-free attentionKind', () => {
    expect([...AUTOMATION_SESSION_LIFECYCLE_ATTENTION_KINDS_V1]).toEqual(['decision', 'approval', 'blocked']);
    const schemaProperties = (AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1 as {
      properties?: Record<string, { enum?: readonly string[] }>;
    }).properties;
    expect(schemaProperties?.attentionKind?.enum).toEqual(['decision', 'approval', 'blocked']);

    expect(AutomationSessionLifecycleFactsSchema.parse({ attentionKind: 'blocked' })).toEqual({
      attentionKind: 'blocked',
    });

    const blockedConfig = AutomationSessionLifecycleConfigurationSchema.parse({
      events: ['userActionRequired'],
      policy: { kind: 'everyMatch' },
      filter: { v: 1, all: [{ field: '/attentionKind', op: 'eq', value: 'blocked' }] },
    });
    const projectedBlocked = projectAutomationSessionLifecycleStructuralConfiguration(blockedConfig);
    expect(matchesAutomationSessionLifecycleFilter(projectedBlocked.filter, { attentionKind: 'blocked' })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(projectedBlocked.filter, { attentionKind: 'decision' })).toBe(false);
    expect(matchesAutomationSessionLifecycleFilter(projectedBlocked.filter, { attentionKind: 'approval' })).toBe(false);
    expect(matchesAutomationSessionLifecycleFilter(projectedBlocked.filter, undefined)).toBe(false);

    const multiConfig = AutomationSessionLifecycleConfigurationSchema.parse({
      events: ['userActionRequired'],
      policy: { kind: 'everyMatch' },
      filter: { v: 1, all: [{ field: '/attentionKind', op: 'in', values: ['decision', 'blocked'] }] },
    });
    expect(matchesAutomationSessionLifecycleFilter(multiConfig.filter, { attentionKind: 'decision' })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(multiConfig.filter, { attentionKind: 'blocked' })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(multiConfig.filter, { attentionKind: 'approval' })).toBe(false);

    // Unfiltered triggers continue matching all attention kinds.
    expect(matchesAutomationSessionLifecycleFilter(undefined, { attentionKind: 'approval' })).toBe(true);

    // Unknown attention kinds are rejected at validation time.
    expect(AutomationSessionLifecycleConfigurationSchema.safeParse({
      events: ['userActionRequired'],
      policy: { kind: 'everyMatch' },
      filter: { v: 1, all: [{ field: '/attentionKind', op: 'eq', value: 'unknown' }] },
    }).success).toBe(false);
  });

  it('supports U2 content-free session lifecycle signal events, threshold filters, occurrences, causes, and templates', () => {
    const expectedU2Events = [
      'contextNearLimit',
      'usageLimitOrAuthFailed',
      'sessionIdle',
      'costThresholdReached',
      'sessionPrUpdated',
      'turnCommitted',
      'turnTestsFailed',
      'planProposed',
    ] as const;

    expect([...AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1]).toEqual([...expectedU2Events]);
    for (const event of expectedU2Events) {
      expect(AutomationSessionLifecycleEventSchema.parse(event)).toBe(event);
      expect(AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1[event]).toEqual([event]);
    }

    // Numeric threshold filtering for contextNearLimit (/contextUsagePercent >= 80)
    const contextConfig = AutomationSessionLifecycleConfigurationSchema.parse({
      events: ['contextNearLimit'],
      policy: { kind: 'everyMatch' },
      filter: { v: 1, all: [{ field: '/contextUsagePercent', op: 'gte', value: 80 }] },
    });
    expect(matchesAutomationSessionLifecycleFilter(contextConfig.filter, { contextUsagePercent: 85 })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(contextConfig.filter, { contextUsagePercent: 80 })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(contextConfig.filter, { contextUsagePercent: 79 })).toBe(false);
    expect(matchesAutomationSessionLifecycleFilter(contextConfig.filter, undefined)).toBe(false);

    // Numeric threshold filtering for costThresholdReached (/costUsd >= 5)
    const costConfig = AutomationSessionLifecycleConfigurationSchema.parse({
      events: ['costThresholdReached'],
      policy: { kind: 'firstMatch' },
      filter: { v: 1, all: [{ field: '/costUsd', op: 'gte', value: 5 }] },
    });
    expect(matchesAutomationSessionLifecycleFilter(costConfig.filter, { costUsd: 5.5 })).toBe(true);
    expect(matchesAutomationSessionLifecycleFilter(costConfig.filter, { costUsd: 4.99 })).toBe(false);

    // Content-free facts validation rejects out-of-range context percentages and negative costs.
    expect(AutomationSessionLifecycleFactsSchema.safeParse({ contextUsagePercent: 101 }).success).toBe(false);
    expect(AutomationSessionLifecycleFactsSchema.safeParse({ costUsd: -1 }).success).toBe(false);
    expect(AutomationSessionLifecycleFactsSchema.parse({ idleMinutes: 20, prAction: 'merged' })).toEqual({
      idleMinutes: 20,
      prAction: 'merged',
    });

    // Occurrence evidence & deterministic occurrence key derivation for U2 signal events
    const triggerId = 'trg_u2_signal_1';
    const occ1 = AutomationSessionLifecycleOccurrenceEvidenceV1Schema.parse({
      v: 1,
      kind: 'sessionLifecycle',
      event: 'contextNearLimit',
      sourceSessionId: 'sess_1',
      occurredAt: 1_700_000_000_000,
      signalId: 'ctx-80-1',
      facts: { contextUsagePercent: 84 },
    });
    const key1 = deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occ1 });
    const key1Replay = deriveAutomationOccurrenceKeyV1({
      triggerId,
      evidence: { ...occ1, occurredAt: 1_700_000_005_000 },
    });
    expect(key1Replay).toBe(key1);
    expect(deriveAutomationOccurrenceKeyV1({
      triggerId,
      evidence: { ...occ1, signalId: 'ctx-80-2' },
    })).not.toBe(key1);

    const occWithTurn = AutomationSessionLifecycleOccurrenceEvidenceV1Schema.parse({
      v: 1,
      kind: 'sessionLifecycle',
      event: 'turnTestsFailed',
      sourceSessionId: 'sess_1',
      sourceTurnId: 'turn_9',
      occurredAt: 1_700_000_010_000,
    });
    const keyWithTurn = deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occWithTurn });
    expect(keyWithTurn).not.toBe(key1);

    // Run cause schema roundtrips U2 events with and without sourceTurnId
    const parsedCause = AutomationRunCauseSchema.parse({
      kind: 'trigger',
      triggerId,
      triggerRevision: 1,
      triggerKind: 'sessionLifecycle',
      occurrenceKey: key1,
      occurredAt: 1_700_000_000_000,
      evidence: {
        event: 'usageLimitOrAuthFailed',
        sourceSessionId: 'sess_1',
        policy: { kind: 'everyMatch' },
      },
    });
    expect(parsedCause.kind === 'trigger' && parsedCause.triggerKind === 'sessionLifecycle' && parsedCause.evidence.event).toBe('usageLimitOrAuthFailed');

    // Standalone U2 starter templates cover U2 signal triggers without colliding with examples.ts
    expect(SESSION_LIFECYCLE_U2_STARTER_TEMPLATES_V1.length).toBeGreaterThanOrEqual(4);
    for (const template of SESSION_LIFECYCLE_U2_STARTER_TEMPLATES_V1) {
      expect(template.triggerSeed.kind).toBe('sessionLifecycle');
      expect(AutomationSessionLifecycleConfigurationSchema.safeParse({
        events: template.triggerSeed.events,
        policy: template.triggerSeed.policy,
        ...(template.triggerSeed.filter ? { filter: template.triggerSeed.filter } : {}),
      }).success).toBe(true);
    }
  });
});
