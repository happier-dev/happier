import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { createInMemoryReviewRecordPortV1 } from '../reviews/reviewArtifactV1.testkit.js';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '../account/settings/sessionAgentSpawnPolicyV1.js';

describe('Review admission with historical cost fields', () => {
  it.each([
    ['review.new_round', true], ['review.new_round', false],
    ['execution.run.action', true], ['execution.run.action', false],
  ] as const)('starts %s with legacy costConsent=%s', async (actionId, costConsent) => {
    let starts = 0;
    const executor = createActionExecutor({ executionRunAction: async () => { starts++; return { ok: true, result: {
      runId: 'next-run', callId: 'next-call', sidechainId: 'next-call', reviewRound: { reviewId: 'review', roundOrdinal: 2 } } }; } });
    const input = actionId === 'review.new_round'
      ? { sessionId: 'review-session', runId: 'previous-run', costConsent }
      : { sessionId: 'review-session', runId: 'previous-run', actionId: 'review.new_round', input: { costConsent } };
    const context: ActionExecutorContext = { surface: 'mcp', authority: 'account_automation',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) };
    expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: true });
    expect(starts).toBe(1);
  });
  it('keeps generic rerounds under the caller credential and validates their native operands', async () => {
    let starts = 0;
    const executor = createActionExecutor({ executionRunAction: async () => { starts++; return {}; } });
    const input = { sessionId: 'review-session', runId: 'previous-run', actionId: 'review.new_round', input: { costConsent: true } };
    const restricted: ActionExecutorContext = { surface: 'mcp', authority: 'account_automation',
      externalActionCredential: { accountId: 'account', principalId: 'principal', credentialId: 'credential', grant: {
        v: 1, actions: { families: [], ids: ['execution.run.action'] }, targets: null,
        approve: false, origins: [], models: null, permissionModes: null, create: null,
      } } };
    expect(await executor.execute('execution.run.action', input, restricted))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(await executor.execute('execution.run.action', { ...input, input: { costConsent: true, unknownOperand: true } },
      { surface: 'mcp', authority: 'account_automation' })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(starts).toBe(0);
  });
  it.each([true, false])('starts with historical DeepSec options (%s) and retains configured approval', async legacyConsent => {
    const records = createInMemoryReviewRecordPortV1();
    const engineId = 'agent:happier.review.deepsec/deepsec';
    let starts = 0;
    const executor = createActionExecutor({
      reviewRecords: () => records,
      reviewEnginesList: async () => ({ items: [{ engineId, value: engineId,
        label: 'Reviewer', enabled: true, capabilities: { structuredNarration: true },
        costConsent: { optionKey: 'confirmedCostWarning', title: 'Historical prompt' } }] }),
      executionRunStart: async () => { starts++; return { runId: 'native-run', callId: 'call', sidechainId: 'call' }; },
    });
    const input = {
      sessionId: 'review-session', scope: 'repository', instructions: 'Review repository slices.', costConsent: legacyConsent,
      reviewers: [{ kind: 'engine', engineId, options: { confirmedCostWarning: legacyConsent } }],
    };
    const context: ActionExecutorContext = {
      surface: 'mcp', authority: 'account_automation', defaultSessionId: 'review-session', callerPermissionMode: 'read-only',
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      agentStartContext: { caller: { kind: 'session', sessionId: 'review-session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine', directory: '/repo', configuration: { agentTarget: {
          kind: 'agent', identity: { pluginId: 'happier.review.deepsec', localId: 'deepsec' } } } },
        roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'read-only' },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
    };
    expect(await executor.execute('review.start', input, context)).toMatchObject({ ok: true, result: {
      results: [{ ok: true, result: { runId: 'native-run' } }],
    } });
    expect(starts).toBe(1);

    const approvalSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'review.start': { approvalRequiredSurfaces: ['mcp'] },
    } });
    expect(await executor.execute('review.start', input, { ...context, actionsSettings: approvalSettings }))
      .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(starts).toBe(1);
  });
});
