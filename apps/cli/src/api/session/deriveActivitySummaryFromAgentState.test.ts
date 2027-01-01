import { describe, expect, it } from 'vitest';

import { resolveAgentStateRequestCoverageOptions } from '@happier-dev/agents';
import { deriveActivitySummaryFromAgentState } from './deriveActivitySummaryFromAgentState';

const localPermissionBridgeCoverageOptions = resolveAgentStateRequestCoverageOptions({ agentId: 'claude' });
const LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE = localPermissionBridgeCoverageOptions?.equivalentSources?.[0] ?? '';
const LOCAL_PERMISSION_BRIDGE_STOPPED_REASON = localPermissionBridgeCoverageOptions?.equivalentCompletedReasons?.[0] ?? '';

describe('deriveActivitySummaryFromAgentState', () => {
  it('projects question delivery intent without disclosing its assumption or manager identity', () => {
    const question = { tool: 'AskUserQuestion', kind: 'user_action' as const,
      arguments: {}, createdAt: 200, turnId: 'turn_1',
      questionV1: { mode: 'continue' as const, assumption: 'private fallback', lasting: false, type: 'blocked' as const },
      currentHandler: { kind: 'session' as const, sessionId: 'private-manager' } };
    const summary = deriveActivitySummaryFromAgentState({ requests: { question } });
    expect(summary.newUserActionRequiredOccurrences).toEqual([{
      requestId: 'question', sourceTurnId: 'turn_1', requestKind: 'user_action', occurredAt: 200,
      followEvent: { kind: 'needs_you', type: 'blocked', mode: 'continue', handling: 'manager' },
    }]);
    expect(JSON.stringify(summary)).not.toContain('private fallback');
    expect(JSON.stringify(summary)).not.toContain('private-manager');
  });
  it('identifies a newly committed answer awaiting delivery without disclosing its content', () => {
    const question = { tool: 'AskUserQuestion', kind: 'user_action' as const, turnId: 'turn',
      arguments: {}, createdAt: 100, responseTarget: { kind: 'session_question_answer', sessionId: 'session' } };
    const pending = { requests: { question } };
    const answered = { completedRequests: { question: { ...question, completedAt: 200, status: 'approved' as const,
      structuredAnswersV1: { choice: ['private answer'] } } } };
    const summary = deriveActivitySummaryFromAgentState(answered, pending);
    expect(summary).toMatchObject({
      pendingUserActionRequestCount: 0,
      hasNewSessionQuestionAnswer: true,
    });
    expect(JSON.stringify(summary)).not.toContain('private answer');
    expect(deriveActivitySummaryFromAgentState(answered, answered)).not.toHaveProperty('hasNewSessionQuestionAnswer');

    const withdrawn = { completedRequests: { question: { ...answered.completedRequests.question, status: 'canceled' as const } } };
    expect(deriveActivitySummaryFromAgentState(withdrawn, pending)).not.toHaveProperty('hasNewSessionQuestionAnswer');
  });

  it('says that a request is a plan without disclosing the plan', () => {
    const request = (tool: string, createdAt: number) => ({ tool, createdAt, turnId: 'turn_1', arguments: { plan: 'private plan' } });
    const summary = deriveActivitySummaryFromAgentState({ requests: {
      native: request('ExitPlanMode', 100), alias: request('exit_plan_mode', 200), write: request('Write', 300),
    } });
    expect(summary.newUserActionRequiredOccurrences.map(occurrence => [occurrence.requestId, occurrence.planProposed]))
      .toEqual([['native', true], ['alias', true], ['write', undefined]]);
    expect(JSON.stringify(summary)).not.toContain('private plan');
  });
  it('counts Action confirmations as approval attention without changing their user-action shape', () => {
    const confirmation = { tool: 'Happier Action confirmation', kind: 'user_action' as const,
      source: 'happier_action', arguments: {}, createdAt: 100 };
    const question = { tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: {}, createdAt: 200 };
    expect(deriveActivitySummaryFromAgentState({ requests: { confirmation, question } })).toMatchObject({
      pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 1, pendingRequestNewestCreatedAt: 200,
    });
  });
  it('counts unresolved permission and user-action requests separately', () => {
    expect(deriveActivitySummaryFromAgentState({
      requests: {
        req_permission: {
          tool: 'Write',
          arguments: { path: '/tmp/a.ts' },
          createdAt: 100,
        },
        req_action: {
          tool: 'AskUserQuestion',
          kind: 'user_action',
          arguments: { question: 'Ship it?' },
          createdAt: 250,
        },
        req_completed: {
          tool: 'Write',
          arguments: { path: '/tmp/b.ts' },
          createdAt: 500,
        },
      },
      completedRequests: {
        req_completed: {
          tool: 'Write',
          arguments: { path: '/tmp/b.ts' },
          status: 'approved',
          completedAt: 600,
        },
      },
    } as any)).toEqual({
      pendingPermissionRequestCount: 1,
      pendingUserActionRequestCount: 1,
      pendingRequestNewestCreatedAt: 250,
      newUserActionRequiredOccurrences: [],
    });
  });

  it('ignores a generated local-bridge request covered by a recent canonical cancellation', () => {
    const question = { questions: [{ question: 'How should I proceed?', options: [{ label: 'Continue' }] }] };

    expect(deriveActivitySummaryFromAgentState({
      requests: {
        perm_generated: {
          tool: 'AskUserQuestion',
          kind: 'user_action',
          arguments: question,
          createdAt: 10_500,
          source: LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE,
        },
      },
      completedRequests: {
        toolu_canonical: {
          tool: 'AskUserQuestion',
          kind: 'user_action',
          arguments: question,
          createdAt: 1_000,
          completedAt: 10_000,
          status: 'canceled',
          reason: LOCAL_PERMISSION_BRIDGE_STOPPED_REASON,
          source: LOCAL_PERMISSION_BRIDGE_REQUEST_SOURCE,
        },
      },
    } as any, undefined, localPermissionBridgeCoverageOptions)).toEqual({
      pendingPermissionRequestCount: 0,
      pendingUserActionRequestCount: 0,
      pendingRequestNewestCreatedAt: null,
      newUserActionRequiredOccurrences: [],
    });
  });

  it('publishes a replacement question once when the provider reuses its id in the same turn', () => {
    const first = { tool: 'AskUserQuestion', kind: 'user_action' as const, turnId: 'turn-1', createdAt: 100, arguments: {} };
    const replacement = { ...first, createdAt: 200 };
    const settled = { completedRequests: { question: { ...first, completedAt: 150, status: 'approved' as const } } };
    const next = { ...settled, requests: { question: replacement } };
    expect(deriveActivitySummaryFromAgentState(next, settled).newUserActionRequiredOccurrences).toMatchObject([
      { requestId: 'question', sourceTurnId: 'turn-1', occurredAt: 200 },
    ]);
    expect(deriveActivitySummaryFromAgentState(next, next).newUserActionRequiredOccurrences).toEqual([]);
  });

  it('publishes a reused permission id on a later turn and suppresses replay of that occurrence', () => {
    const first = { tool: 'Write', turnId: 'turn-a', createdAt: 100, arguments: {} };
    const replacement = { ...first, turnId: 'turn-b' };
    const pending = { requests: { permission: first } };
    const settled = { completedRequests: { permission: { ...first, completedAt: 150, status: 'approved' as const } } };
    const next = { requests: { permission: replacement } };

    expect(deriveActivitySummaryFromAgentState(pending, pending).newUserActionRequiredOccurrences).toEqual([]);
    expect(deriveActivitySummaryFromAgentState(next, settled).newUserActionRequiredOccurrences).toMatchObject([
      { requestId: 'permission', sourceTurnId: 'turn-b', requestKind: 'permission', occurredAt: 100 },
    ]);
    expect(deriveActivitySummaryFromAgentState(next, next).newUserActionRequiredOccurrences).toEqual([]);
  });

  it('projects only newly added main-turn request identities without private request content', () => {
    const previous = {
      requests: {
        req_existing: {
          tool: 'Write',
          arguments: { secret: 'old' },
          createdAt: 100,
          turnId: 'turn_1',
        },
      },
      completedRequests: {
        req_reused: {
          tool: 'Write',
          arguments: { secret: 'settled' },
          createdAt: 50,
          completedAt: 75,
          status: 'approved',
        },
      },
    };
    const updated = {
      requests: {
        ...previous.requests,
        req_permission: {
          tool: 'Write',
          arguments: { secret: 'do-not-project' },
          createdAt: 200,
          turnId: 'turn_2',
        },
        req_action: {
          tool: 'AskUserQuestion',
          kind: 'user_action',
          arguments: { question: 'do-not-project' },
          createdAt: 250,
          turnId: 'turn_2',
        },
        req_subagent: {
          tool: 'Write',
          arguments: {},
          createdAt: 300,
          turnId: 'turn_2',
          subagentRef: { id: 'subagent' },
        },
        req_sidechain: {
          tool: 'Write',
          arguments: {},
          createdAt: 350,
          turnId: 'turn_2',
          sidechainId: 'sidechain',
        },
        req_without_turn: {
          tool: 'Write',
          arguments: {},
          createdAt: 400,
        },
        req_reused: {
          tool: 'Write',
          arguments: {},
          createdAt: 450,
          turnId: 'turn_2',
        },
      },
      completedRequests: previous.completedRequests,
    };

    expect(deriveActivitySummaryFromAgentState(updated as any, previous as any))
      .toMatchObject({
        newUserActionRequiredOccurrences: [
          {
            requestId: 'req_permission',
            sourceTurnId: 'turn_2',
            requestKind: 'permission',
            occurredAt: 200,
          },
          {
            requestId: 'req_action',
            sourceTurnId: 'turn_2',
            requestKind: 'user_action',
            occurredAt: 250,
          },
        ],
      });
  });
});
