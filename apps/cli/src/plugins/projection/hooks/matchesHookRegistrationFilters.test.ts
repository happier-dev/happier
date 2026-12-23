import { describe, expect, it } from 'vitest';

import type { HookEventEnvelopeV1 } from '@happier-dev/protocol';

import type { ResolvedActivatedHookRegistration } from '@/plugins/projection/registry/types';
import { matchesHookRegistrationFilters } from './matchesHookRegistrationFilters';

function createEnvelope(overrides: Partial<HookEventEnvelopeV1> = {}): HookEventEnvelopeV1 {
  return {
    hookVersion: 1,
    eventId: 'session.spawned',
    category: 'lifecycle',
    scope: 'session',
    timestampMs: 1,
    payload: {},
    ...overrides,
  };
}

function createRegistration(
  filters?: Readonly<Record<string, unknown>>,
): ResolvedActivatedHookRegistration {
  return {
    provenance: 'external',
    source: { kind: 'path' },
    pluginId: 'acme.filters',
    manifestPath: '/plugins/acme/.happier-plugin/plugin.json',
    daemonEntryPath: '/plugins/acme/daemon.mjs',
    sourceSpec: { kind: 'path', locator: '/plugins/acme' },
    definition: {
      id: 'session.spawned',
      category: 'lifecycle',
      scope: 'session',
    ...(filters ? { filters } : {}),
      executionKind: 'observe',
    },
  } as unknown as ResolvedActivatedHookRegistration;
}

describe('matchesHookRegistrationFilters', () => {
  it('matches runtimeTargetId against the canonical envelope backendTarget', () => {
    expect(matchesHookRegistrationFilters(
      createEnvelope({ backendTarget: 'acme.runtime' }),
      createRegistration({ runtimeTargetId: 'acme.runtime' }),
    )).toBe(true);
  });

  it('rejects runtimeTargetId when the envelope runtime target differs', () => {
    expect(matchesHookRegistrationFilters(
      createEnvelope({ backendTarget: 'other.runtime' }),
      createRegistration({ runtimeTargetId: 'acme.runtime' }),
    )).toBe(false);
  });

  it('matches a sessionId filter against the exact opaque agentSessionId bytes', () => {
    expect(matchesHookRegistrationFilters(
      createEnvelope({ agentSessionId: 'agent/session+1=' }),
      createRegistration({ sessionId: 'agent/session+1=' }),
    )).toBe(true);
  });

  it('never folds a padded opaque agentSessionId onto its stripped sibling', () => {
    expect(matchesHookRegistrationFilters(
      createEnvelope({ agentSessionId: ' agent-session-1' }),
      createRegistration({ sessionId: 'agent-session-1' }),
    )).toBe(false);
    expect(matchesHookRegistrationFilters(
      createEnvelope({ agentSessionId: 'agent-session-1\n' }),
      createRegistration({ sessionId: 'agent-session-1' }),
    )).toBe(false);
  });

  it('keeps Happier-owned happySessionId normalization for the sessionId filter', () => {
    expect(matchesHookRegistrationFilters(
      createEnvelope({ happySessionId: ' happy-session-1 ' }),
      createRegistration({ sessionId: 'happy-session-1' }),
    )).toBe(true);
  });

  it('keeps retired backend/provider filter aliases fail-closed', () => {
    expect(matchesHookRegistrationFilters(
      createEnvelope({ backendTarget: 'acme.runtime' }),
      createRegistration({ backendTargetId: 'acme.runtime' }),
    )).toBe(false);
    expect(matchesHookRegistrationFilters(
      createEnvelope({ backendTarget: 'acme.runtime' }),
      createRegistration({ backendId: 'acme.runtime' }),
    )).toBe(false);
    expect(matchesHookRegistrationFilters(
      createEnvelope({ backendTarget: 'acme.runtime' }),
      createRegistration({ providerId: 'acme.runtime' }),
    )).toBe(false);
  });

  it('matches actionIds filters against envelope payload.actionId and rejects non-matching Actions', () => {
    const actionEnvelope = (actionId?: string) => createEnvelope({
      eventId: 'action.execute.after',
      category: 'lifecycle',
      scope: 'tool',
      payload: actionId ? { actionId } : {},
    });
    const actionRegistration = (actionIds: readonly string[]) => ({
      ...createRegistration({ actionIds }),
      definition: {
        ...createRegistration({ actionIds }).definition,
        id: 'action.execute.after',
        category: 'lifecycle' as const,
        scope: 'tool' as const,
      },
    }) as unknown as ResolvedActivatedHookRegistration;

    expect(matchesHookRegistrationFilters(actionEnvelope('review.start'), actionRegistration(['review.start']))).toBe(true);
    expect(matchesHookRegistrationFilters(actionEnvelope('workflow.run.start'), actionRegistration(['review.start']))).toBe(false);
    expect(matchesHookRegistrationFilters(actionEnvelope(), actionRegistration(['review.start']))).toBe(false);
  });
});
