import { describe, expect, it } from 'vitest';

import {
  AUTOMATION_SESSION_LIFECYCLE_ATTENTION_KINDS_V1,
  AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1,
  AutomationSessionLifecycleConfigurationSchema,
  AutomationSessionLifecycleFactsSchema,
  projectAutomationSessionLifecycleStructuralConfiguration,
  projectAutomationSessionLifecycleLaunchProfileId,
  matchesAutomationSessionLifecycleFilter,
} from './automationSessionLifecycle.js';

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
});
