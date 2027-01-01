import { builtin, harness, goalConditions, latencyCondition, commandMeasurement, orderCases, orderSuite, orderReading } from './builtins.composed.testkit';
import { bindProductAnalyticsReadingV1, ProductAnalyticsReadingInputV1Schema } from '@happier-dev/database-protocol/v1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { readProductAnalyticsSelection } from '../../../../../packages/plugins/analytics-views/src/viewProductAnalytics';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { type ActionExecutorDeps } from '@happier-dev/protocol';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { type SessionGoalCheckBatchV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { SessionGoalGetResponseV1Schema, type SessionGoalSetRequestV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it.each([33, 34])('settles a fixed Goal from the command report with %i of 34 orders', async passed => {
    const machineCommandRun = vi.fn(async () => orderReading(orderCases, passed === 34));
    const h = harness({ happierGoal: true, bypassCommandApprovals: true, goalConditions: [orderSuite],
      checks: [{ verdict: 'done' }], rawAgentOutput: JSON.stringify, machineCommandRun });
    await h.run(builtin('keep-going'), { maxRounds: 1 });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const reading = h.store.list().find(row => row.reading !== undefined);
    expect(machineCommandRun).toHaveBeenCalledTimes(1);
    expect(goal).toMatchObject({
      status: passed === 34 ? 'complete' : 'active',
      conditionAnswers: [{
        verdict: passed === 34 ? 'met' : 'not_known',
        coverage: { passed, checked: passed, total: 34 },
        evidence: expect.arrayContaining([{
          kind: 'invocation', invocation: { runId: reading?.runId,
            invocationRecordId: reading?.recordId, invocationAttempt: String(reading?.attempt) },
        }]),
      }],
    });
  });

  it('keeps the original fixed Goal coverage and requires a fresh reading after removing an order', async () => {
    const revised = { ...orderSuite, caseIds: orderCases.slice(0, -1) };
    const reason = 'Order 34 was removed from the acceptance test.';
    const machineCommandRun = vi.fn()
      .mockImplementationOnce(async () => orderReading(orderCases, false))
      .mockImplementationOnce(async () => {
        const previous = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
        await h.saveGoal({ conditions: [revised], expectedRevision: previous?.revision, conditionChangeReason: reason });
        return orderReading(orderCases);
      })
      .mockImplementationOnce(async () => orderReading(revised.caseIds));
    const h = harness({ happierGoal: true, bypassCommandApprovals: true, goalConditions: [orderSuite],
      checks: [{ verdict: 'done' }, { verdict: 'done' }, { verdict: 'done' }],
      rawAgentOutput: JSON.stringify, machineCommandRun });

    await h.run(builtin('keep-going'), { maxRounds: 1 }, true, 'orders-short');
    const original = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(original?.conditionAnswers).toMatchObject([{ coverage: { passed: 33, checked: 33, total: 34 } }]);

    await h.run(builtin('keep-going'), { maxRounds: 1 }, true, 'orders-old-scope');
    const beforeFreshCheck = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(beforeFreshCheck?.revision).not.toBe(original?.revision);
    expect(beforeFreshCheck).toMatchObject({ status: 'active', conditions: [revised],
      conditionHistory: [
        { reason, answer: { condition: { caseIds: orderCases }, coverage: { passed: 33, checked: 33, total: 34 } } },
        { answer: { revision: original?.revision, coverage: { passed: 34, checked: 34, total: 34 } } },
      ],
    });
    expect(beforeFreshCheck?.conditionAnswers ?? []).toEqual([]);

    await h.run(builtin('keep-going'), { maxRounds: 1 }, true, 'orders-new-scope');
    const fresh = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(fresh).toMatchObject({ status: 'complete',
      conditionAnswers: [{ revision: beforeFreshCheck?.revision, condition: { caseIds: revised.caseIds },
        coverage: { passed: 33, checked: 33, total: 33 } }],
    });
    expect(machineCommandRun).toHaveBeenCalledTimes(3);
  });

  it.each([33, 34])('requires the second opinion to address each fixed Goal order (%i of 34)', async passed => {
    const condition = { ...goalConditions[0]!, proof: 'independent' as const, caseIds: orderCases };
    const conditionAnswers = orderCases.map(caseId =>
      ({ conditionId: condition.id, caseId, verdict: 'met', reason: 'The order passed.' }));
    const h = harness({ happierGoal: true, goalConditions: [condition], checks: [{ verdict: 'done', conditionAnswers }],
      opinionConditionAnswers: conditionAnswers.slice(0, passed), rawAgentOutput: JSON.stringify });
    await h.run(builtin('keep-going'), { maxRounds: 1 });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const opinion = h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed');
    expect(h.events).toEqual(['check', 'second-opinion']);
    expect(goal).toMatchObject({ status: passed === 34 ? 'complete' : 'active',
      conditionAnswers: [{
        coverage: { passed, checked: passed, total: 34 },
        evidence: expect.arrayContaining([{
          kind: 'invocation', invocation: { runId: opinion?.runId,
            invocationRecordId: opinion?.recordId, invocationAttempt: String(opinion?.attempt) },
        }]),
      }],
    });
  });

  it.each([
    { count: 0, value: 1.8, verdict: 'not_known' },
    { count: 1, value: 3, verdict: 'not_met' },
    { count: 1, value: 1.8, verdict: 'met' },
    { count: 3, value: 1.8, verdict: 'met' },
  ] as const)('uses $count sourced Goal readings once before the verdict ($value s → $verdict)', async ({ count, value, verdict }) => {
    const subjects = Array.from({ length: Math.max(1, count) }, (_, index) => `page-${index + 1}`);
    const calls: string[] = [];
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      goalConditions: subjects.map(subject => latencyCondition(subject, count ? subject : undefined)),
      checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result),
      machineCommandRun: async ({ command }) => {
        calls.push(command);
        return commandMeasurement(command, value);
      },
      observeNativeStart: async () => {
        expect(calls).toEqual(count ? subjects : []);
      },
    });
    const run = await h.run(builtin('keep-going'), { maxRounds: 1 });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const readingRows = h.store.list().filter(row => row.reading !== undefined);
    expect(readingRows).toHaveLength(count);
    expect(h.store.list().filter(row => row.blockId.startsWith('goal-source-'))).toHaveLength(count);
    expect(h.store.list().filter(row => row.blockId === 'goal-sources')).toHaveLength(count ? 1 : 0);
    expect(calls).toHaveLength(count);
    expect(h.launches).toHaveLength(1);
    expect(h.events).toEqual(['check']);
    expect(goal).toMatchObject({ status: verdict === 'met' ? 'complete' : 'active',
      conditionAnswers: subjects.map(conditionId => ({ conditionId, verdict,
        ...(count ? { value: { value, unit: 's', period: { from: 0, to: 1 } } } : {}) })) });
    expect(run.finalOutput).toMatchObject(verdict === 'met'
      ? { kind: 'stop_condition', arm: 0 } : { kind: 'exhausted', rounds: 1 });
  });

  it('saves an unread Command condition and uses its first report on Keep going', async () => {
    const command = vi.fn(async () => {
      const { report, ...output } = commandMeasurement('checkout', 1.8);
      const { revision: _revision, ...withoutRevision } = report;
      return { ...output, report: withoutRevision };
    });
    const { measure: _measure, subject: _subject, ...condition } = latencyCondition('checkout', 'checkout');
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result), machineCommandRun: command });
    await expect(h.saveGoal({ objective: 'Finish the objective', conditions: [condition] })).resolves.toMatchObject({
      workState: { items: [expect.objectContaining({ conditions: [condition] })] },
    });
    expect(command).not.toHaveBeenCalled();
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'complete', conditions: [condition], conditionAnswers: [
      { conditionId: 'checkout', verdict: 'met', value: { value: 1.8, unit: 's' } },
    ] });
    expect(command).toHaveBeenCalledTimes(1);
    const source = h.store.list().find(row => row.blockId === 'goal-source-1');
    expect(source?.reading?.source).not.toHaveProperty('revision');
  });

  it('uses the exact settled contribution for a Goal catalog reading', async () => {
    const action = { pluginId: 'com.acme.metrics', localId: 'read' };
    const definition = ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: 'com.acme.metrics/actions/read', title: 'Read latency', description: null, safety: 'safe',
      placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    });
    const invokeContributedAction = vi.fn<NonNullable<ActionExecutorDeps['invokeContributedAction']>>(
      async () => ({ ok: true, result: commandMeasurement('checkout', 1.8).report.reading }),
    );
    const h = harness({ happierGoal: true, contributedActions: [definition], invokeContributedAction,
      goalConditions: [{ ...latencyCondition('checkout'), source: {
        kind: 'reading', binding: { action, inputs: {}, rangeInput: 'requestedPeriod',
          granularity: 'hour', measure: 'p95', unit: 's', subject: 'checkout' },
        range: { from: 0, to: 1 },
      } }], checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result) });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    expect(invokeContributedAction).toHaveBeenCalledTimes(1);
    expect(invokeContributedAction.mock.calls[0]?.[0]).toMatchObject({
      action, input: { requestedPeriod: { from: 0, to: 1 } }, context: { admittedReadOnlyContributedAction: true },
    });
    const reader = h.store.list().find(row => row.blockId === 'goal-source-1');
    const invocation = { runId: reader?.runId, invocationRecordId: reader?.recordId, invocationAttempt: String(reader?.attempt) };
    expect(reader?.reading).toMatchObject({ source: { kind: 'catalog', invocation, action } });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'complete', conditionAnswers: [
      { conditionId: 'checkout', verdict: 'met', value: { value: 1.8 }, evidence: [{ kind: 'invocation', invocation }] },
    ] });
  });

  it.each([
    { mode: 'latest', secondValue: 12, verdict: 'met', status: 'complete' },
    { mode: 'gap', secondValue: undefined, verdict: 'not_known', status: 'active' },
    { mode: 'fixed', secondValue: 3, verdict: 'not_met', status: 'active' },
  ] as const)('reads the $mode Analytics period through Keep going and reopens its Goal evidence', async ({
    mode, secondValue, verdict, status,
  }) => {
    const week = 7 * 86_400_000;
    const start = Date.UTC(2026, 11, 7);
    const first = { from: start, to: start + week };
    const second = { from: first.to, to: first.to + week };
    let now = first.to + week / 2;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    onTestFinished(() => { clock.mockRestore(); });

    const binding = bindProductAnalyticsReadingV1({
      source: { kind: 'product-analytics', query: { operation: 'trend', input: {
        serverId: 'home', environmentId: 'checkout-production', since: first.from,
        until: first.to, bucketMs: week, event: 'checkout_started',
      } } },
      presentation: { kind: 'chart', measure: 'uniqueActors' },
    });
    if (!binding?.rangeInput) throw new Error('Expected the Analytics chart to offer a ranged reading');
    const range = mode === 'fixed' ? { range: first } : {};
    const condition = {
      id: 'checkout-actors', kind: 'measure', name: 'Checkout actors', proof: 'self', mustStay: false,
      measure: binding.measure, unit: binding.unit, subject: binding.subject,
      comparator: 'gte', target: '10', precision: 0,
      source: { kind: 'reading', binding: { ...binding, rangeInput: binding.rangeInput }, ...range },
    } as const;
    const definition = ActionDefinitionV1Schema.parse({
      kindVersion: 1, id: `${binding.action.pluginId}/actions/${binding.action.localId}`,
      title: 'Read selected Analytics', description: null, safety: 'safe',
      placements: [], slash: null, bindings: null, examples: null, surfaces: { agent: true }, inputHints: null,
      inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    });
    const queried = vi.fn(async (_action: string, input: unknown) => {
      const { since, until } = (input as { input: { since: number; until: number } }).input;
      return { result: { totalEvents: 100, uniqueActors: 100, buckets: [
        { at: first.from, events: 3, uniqueActors: 3 },
        ...(mode === 'gap' ? [] : [{ at: second.from, events: 12, uniqueActors: 12 }]),
        { at: second.to, events: 99, uniqueActors: 99 },
      ].filter(bucket => bucket.at >= since && bucket.at < until) } };
    });
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>();
    const h = harness({
      happierGoal: true, contributedActions: [definition],
      invokeContributedAction: async ({ input, signal }) => {
        const result = await readProductAnalyticsSelection(ProductAnalyticsReadingInputV1Schema.parse(input), {
          invokedAtMs: Date.now(), signal: signal ?? new AbortController().signal,
          // The stub serves only the hosted Analytics Action from this reader.
          services: { actions: { execute: queried as ActionsService['execute'] } },
        });
        // The stored evidence must still use the period requested before the boundary.
        if (queried.mock.calls.length === 1) now += week;
        return { ok: true, result };
      },
      checks: [{ verdict: 'done' }, { verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result),
      beforeGoalCheckPublish: publish,
    });
    const saved = SessionGoalGetResponseV1Schema.parse(await h.saveGoal({
      objective: 'Reach weekly checkout activity', conditions: [condition],
    })).workState?.items[0];
    expect(saved).toMatchObject({ status: 'active' });

    await expect(h.run(builtin('keep-going'), { maxRounds: 2 })).resolves.toMatchObject({ state: 'succeeded' });
    const finalPeriod = mode === 'fixed' ? first : second;
    expect(queried.mock.calls.map(([, input]) => input)).toMatchObject([first, finalPeriod].map(period => ({
      operation: 'trend', input: { since: period.from, until: period.to, event: 'checkout_started' },
    })));
    expect(publish.mock.calls.map(([batch]) => batch.answers)).toMatchObject([
      [{ verdict: 'not_met', value: { value: 3, unit: 'count', period: first } }],
      [{ verdict, ...(secondValue === undefined
        ? { evidenceReason: 'reading_partial' }
        : { value: { value: secondValue, unit: 'count', period: finalPeriod } }) }],
    ]);
    const reopened = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(reopened).toMatchObject({
      revision: saved?.revision, status, conditions: [condition], conditionAnswers: publish.mock.calls[1]?.[0].answers,
    });
    if (secondValue === undefined) expect(reopened?.conditionAnswers?.[0]).not.toHaveProperty('value');
  });

  it('runs each admitted Goal source once again in the next check round', async () => {
    const command = vi.fn(async () => commandMeasurement('checkout', 3));
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      goalConditions: [latencyCondition('checkout', 'checkout')], checks: [{ verdict: 'done' }, { verdict: 'done' }],
      rawAgentOutput: result => JSON.stringify(result), machineCommandRun: command });
    const run = await h.run(builtin('keep-going'), { maxRounds: 2 });
    expect(run.finalOutput).toMatchObject({ kind: 'exhausted', rounds: 2 });
    expect(command).toHaveBeenCalledTimes(2);
    expect(h.launches).toHaveLength(2);
    const rows = h.store.list().filter(row => row.reading !== undefined);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map(row => JSON.stringify(row.path.scope))).size).toBe(2);
  });

  it('preserves the Command approval refusal on its Goal condition without dispatching', async () => {
    const command = vi.fn(async () => commandMeasurement('checkout', 1.8));
    const h = harness({ happierGoal: true,
      goalConditions: [latencyCondition('checkout', 'checkout')], checks: [{ verdict: 'done' }],
      rawAgentOutput: result => JSON.stringify(result), machineCommandRun: command });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    expect(command).not.toHaveBeenCalled();
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const invocation = h.store.list().find(row => row.blockId === 'goal-source-1');
    expect(invocation).toMatchObject({ lifecycle: 'failed', reason: 'approvals_not_supported' });
    expect(goal).toMatchObject({ status: 'active', conditionAnswers: [
      { conditionId: 'checkout', verdict: 'not_known', evidenceReason: 'source_failed', sourceFailure: {
        code: 'approvals_not_supported', invocation: { invocationRecordId: invocation?.recordId },
      } },
    ] });
  });

  it('keeps a failed Goal reading typed and counts a sibling reading', async () => {
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      goalConditions: [latencyCondition('checkout', 'checkout'), latencyCondition('catalog', 'catalog')],
      checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result),
      machineCommandRun: async ({ command }) => command === 'checkout'
        ? { exitCode: 1, stdout: '', stderr: 'Unavailable',
          report: { revision: 'checked-out-commit', environment: 'browser', runner: 'fixture-machine',
            reading: { kind: 'unavailable', reason: 'command_failed' } } }
        : commandMeasurement(command, 1.8),
    });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    const failed = h.store.list().find(row => row.blockId === 'goal-source-1');
    expect(failed).toMatchObject({ lifecycle: 'failed', reason: 'command_failed',
      reading: { reading: { kind: 'unavailable', reason: 'command_failed' } } });
    expect(goal).toMatchObject({ status: 'active', conditionAnswers: [
      { conditionId: 'checkout', verdict: 'not_known', evidenceReason: 'source_failed', sourceFailure: {
        code: 'command_failed',
        invocation: { runId: failed?.runId, invocationRecordId: failed?.recordId, invocationAttempt: String(failed?.attempt) },
      } },
      { conditionId: 'catalog', verdict: 'met' },
    ] });
    expect(h.store.list().filter(row => row.reading)).toHaveLength(2);
  });

  it('keeps a Goal reading issued before an edit in history', async () => {
    const original = latencyCondition('checkout', 'checkout');
    const changed = { ...original, target: '1' };
    const h = harness({ happierGoal: true, bypassCommandApprovals: true,
      goalConditions: [original], checks: [{ verdict: 'done' }], rawAgentOutput: result => JSON.stringify(result),
      machineCommandRun: async () => {
        await expect(h.saveGoal({ conditions: [changed] })).resolves.toMatchObject({
          workState: { items: [expect.objectContaining({ conditions: [changed] })] },
        });
        return commandMeasurement('checkout', 1.8);
      },
    });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'active', conditions: [changed],
      conditionHistory: [{ answer: { conditionId: 'checkout', verdict: 'met' } }] });
    expect(goal?.conditionAnswers ?? []).toEqual([]);
  });

  it('keeps person and unaddressed measure conditions open despite the checker claiming success', async () => {
    const conditions = [
      { ...goalConditions[0]!, proof: 'person' as const },
      { id: 'latency', name: 'Checkout latency', kind: 'measure', measure: 'p95', subject: 'checkout',
        comparator: 'lte', target: '200', unit: 'ms', precision: 0, proof: 'self', mustStay: false },
    ] satisfies NonNullable<SessionGoalSetRequestV1['conditions']>;
    const conditionAnswers = conditions.map(condition => ({
      conditionId: condition.id, verdict: 'met', reason: 'Everything passed.',
    }));
    const h = harness({ happierGoal: true, goalConditions: conditions, checks: [{ verdict: 'done', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value) });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 },
    });
    expect(h.events).toEqual(['check']);
    expect(h.goals).toHaveLength(0);
    expect(h.goalReceiptWrites).toBe(1);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'active', conditionAnswers: [
      { conditionId: 'checkout-tests', verdict: 'not_known', evidenceReason: 'proof_missing' },
      { conditionId: 'latency', verdict: 'not_known', evidenceReason: 'selection_missing' },
    ] });
  });
});
