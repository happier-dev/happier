import { builtin, harness, firingGoalFixture, latencyCondition, commandMeasurement, orderCases, orderSuite, orderReading } from './builtins.composed.testkit';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { bindProductAnalyticsReadingV1 } from '@happier-dev/database-protocol/v1';
import { describe, expect, it, vi } from 'vitest';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { WorkflowRuntimeInterruption } from './coordinator';
import { resolveAutomationWorkflowOccurrenceSeed } from './input';
import { type SessionGoalCheckBatchV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { SessionGoalGetResponseV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it.each([
    { kind: 'claude', opens: true },
    { kind: 'claude', opens: false },
    { kind: 'claude', opens: true, clearFails: true },
    { kind: 'codex', opens: true },
  ] as const)('closes a reached $kind Goal when the Session opens: $opens', async nativeGoal => {
    const { rows, removals, firing, workflowAction } = await firingGoalFixture();
    const cases = orderCases.slice(0, 33);
    const condition = { ...orderSuite, caseIds: cases };
    const trigger = rows.get(firing.automationId)!.triggers[0]!;
    const event = { v: 1 as const, kind: 'sessionLifecycle' as const, event: 'parentTurnCompleted' as const,
      sourceSessionId: firing.sessionId, sourceTurnId: 'turn', occurredAt: 1 };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: trigger.kind,
      triggerId: trigger.id, triggerRevision: trigger.revision, occurredAt: event.occurredAt,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id, evidence: event }),
      evidence: { event: event.event, sourceSessionId: event.sourceSessionId,
        sourceTurnId: event.sourceTurnId, policy: { kind: 'everyMatch' } } });
    const h = harness({ nativeGoal, workflowAction, goalConditions: [condition], bypassCommandApprovals: true,
      machineCommandRun: async () => orderReading(cases), checks: [{ verdict: 'done' }], rawAgentOutput: JSON.stringify });
    const run = await h.run(builtin('keep-going'), resolveAutomationWorkflowOccurrenceSeed({
      automationId: firing.automationId, cause, openedEvidence: null,
    }), true, 'first-occurrence');
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.store.list().filter(row => row.blockId === 'check')).toHaveLength(1);
    expect(await h.reopenGoal()).toMatchObject({ workState: { items: [{
      status: 'complete', conditionAnswers: [{ verdict: 'met', coverage: { passed: 33, checked: 33, total: 33 } }],
    }] } });
    const completion = h.store.list().find(row => row.blockId === 'complete-goal');
    expect(completion).toMatchObject({ lifecycle: 'completed' });
    if ('clearFails' in nativeGoal) expect(completion?.result).toMatchObject({ agentGoalFailure: 'native_clear_failed' });
    expect(h.store.list()).toContainEqual(expect.objectContaining({ blockId: 'detach', lifecycle: 'completed' }));
    expect(removals).toEqual([firing.triggerId]);
    expect(rows.get(firing.automationId)?.triggers).toEqual([]);
    expect(h.nativeGoalCalls).toEqual(nativeGoal.kind === 'claude' && nativeGoal.opens ? ['set', 'clear'] : ['set']);
  });

  it.each([
    { value: 1.8, verdict: 'met', status: 'complete' },
    { value: 3, verdict: 'not_met', status: 'active' },
    { value: null, verdict: 'not_known', status: 'active' },
  ] as const)('handles an ordinary Agent turn when the saved condition is $verdict', async ({ value, verdict, status }) => {
    const { firing, workflowAction } = await firingGoalFixture();
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>();
    const h = harness({ nativeGoal: { kind: 'claude', opens: true }, workflowAction,
      goalConditions: [latencyCondition('checkout', value === null ? undefined : 'check-orders')], bypassCommandApprovals: true,
      machineCommandRun: async () => commandMeasurement('checkout', value ?? 1.8),
      checks: [{ verdict: 'done' }], rawAgentOutput: JSON.stringify, beforeGoalCheckPublish: publish,
      beforeInvocationCommit: fact => {
        if (fact.lifecycle === 'completed' && publish.mock.calls.length === 1) throw new WorkflowRuntimeInterruption();
      } });
    // Leave the actual saved reading for the Agent to use before the Workflow reaches completion.
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).rejects.toThrow('runtime_interrupted');
    const before = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(before).toMatchObject({ status: 'active', revision: expect.any(String), conditionAnswers: [{ verdict }] });
    const result = await h.executeAction('session.goal.set', { sessionId: firing.sessionId, status: 'complete',
      expectedRevision: before?.revision,
    }, { surface: 'agent', authority: 'account_automation', defaultSessionId: firing.sessionId,
      actionCaller: { kind: 'session', sessionId: firing.sessionId, starterDepth: 0, turnDepth: 0 },
    });
    if (verdict === 'met') expect(result).toMatchObject({ ok: true });
    else expect(result).toMatchObject({ ok: false, errorCode: 'goal_conditions_open' });
    expect(await h.reopenGoal()).toMatchObject({ workState: { items: [{ status, revision: before?.revision }] } });
    expect(h.nativeGoalCalls).toEqual(verdict === 'met' ? ['set', 'clear'] : []);
  });

  it("removes an attached Keep going on a person's Finish", async () => {
    const { rows, firing, workflowAction, triggers } = await firingGoalFixture();
    const h = harness({ nativeGoal: { kind: 'claude', opens: true }, workflowAction, goalConditions: [orderSuite],
      bypassCommandApprovals: true, machineCommandRun: async () => orderReading(orderCases, false),
      checks: [{ verdict: 'done' }], rawAgentOutput: JSON.stringify,
      prepareNativeGoalOwner: async () => {
        await triggers.removeSessionKeepGoingTriggers({ sessionId: firing.sessionId },
          { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' } });
      },
    });
    await h.run(builtin('keep-going'), { maxRounds: 1 });
    expect(rows.get(firing.automationId)?.triggers).toHaveLength(1);
    expect(await h.saveGoal({ status: 'complete' })).toMatchObject({ workState: { items: [{ status: 'complete' }] } });
    expect(rows.get(firing.automationId)?.triggers).toEqual([]);
    expect(h.nativeGoalCalls).toEqual(['clear']);
  });

  it('records actual Keep going rounds with incomplete cases and an unavailable Analytics reading', async () => {
    const binding = bindProductAnalyticsReadingV1({
      source: { kind: 'product-analytics', query: { operation: 'trend', input: {
        serverId: 'home', environmentId: 'checkout-production', since: 0,
        until: 86_400_000, bucketMs: 86_400_000, event: 'checkout_started',
      } } },
      presentation: { kind: 'chart', measure: 'uniqueActors' },
    });
    if (!binding?.rangeInput) throw new Error('Expected the Analytics chart to offer a ranged reading');
    const definition = ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: `${binding.action.pluginId}/actions/${binding.action.localId}`,
      title: 'Read selected Analytics', description: null, safety: 'safe',
      placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    });
    const h = harness({ happierGoal: true, bypassCommandApprovals: true, contributedActions: [definition],
      goalConditions: [orderSuite, {
        id: 'checkout-actors', kind: 'measure', name: 'Checkout actors', proof: 'self', mustStay: false,
        measure: binding.measure, unit: binding.unit, subject: binding.subject,
        comparator: 'gte', target: '10', precision: 0,
        source: { kind: 'reading', binding: { ...binding, rangeInput: binding.rangeInput }, range: { from: 0, to: 86_400_000 } },
      }],
      machineCommandRun: async () => orderReading(orderCases, false),
      invokeContributedAction: async () => ({ ok: false, errorCode: 'plugin_account_execution_artifact_unavailable',
        error: 'plugin_account_execution_artifact_unavailable' }),
      checks: Array.from({ length: 4 }, () => ({ verdict: 'done' })),
      rawAgentOutput: JSON.stringify,
    });
    const run = await h.run(builtin('keep-going'), { maxRounds: 4 });
    const checks = h.store.list().filter(row => row.blockId === 'check' && row.lifecycle === 'completed');
    expect(h.store.list()).toContainEqual(expect.objectContaining({ blockId: 'goal-source-2', lifecycle: 'failed' }));
    expect(await h.readGoal()).toMatchObject({ workState: { items: [{ status: 'active', conditionAnswers: [
      expect.objectContaining({ conditionId: orderSuite.id, verdict: 'not_known', coverage: { passed: 33, checked: 33, total: 34 } }),
      expect.objectContaining({ conditionId: 'checkout-actors', verdict: 'not_known' }),
    ] }] } });
    expect(checks).toHaveLength(4);
    expect(run.finalOutput).toMatchObject({ kind: 'exhausted', rounds: checks.length });
  });
});
