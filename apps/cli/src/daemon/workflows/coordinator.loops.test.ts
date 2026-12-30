import { setWorkflowBlockOnlyWhen } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import {
  parseWorkflowDocumentJsonV1, parseWorkflowDocumentYamlIngressV1,
  serializeWorkflowDocumentJsonV1, serializeWorkflowDocumentYamlV1,
} from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinition, type WorkflowDefinitionV1, type WorkflowCondition } from '@happier-dev/protocol/workflows';
import { WorkflowRuntimeInterruption, type WorkflowCoordinatorStore, type WorkflowStepExecutor } from './coordinator';
import { createDeferred } from '@/testkit/async/deferred';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { projectWorkflowRetainedRuntimeSelectionV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { materializeWorkflowStepInput, WorkflowInputResolutionError } from './input';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;
const workspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
const step = (id: string) => ({ kind: 'step' as const, id, document: { text: id, references: [], attachments: [] },
  input: [], result: { kind: 'text' as const }, execution: { conversation: { kind: 'fresh' as const } } });
const outcome = { kind: 'result' as const, producer: { blockId: 'rounds', scope: { kind: 'current' as const } }, path: ['outcome'] };
const run = (definition: WorkflowDefinitionV1) => ({ runId: 'loop-run', definition, inputs: {},
  executionTarget: { kind: 'session' as const }, authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } });
const workflow = (blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({ version: 1, inputs: [], defaults: { agentTarget }, blocks });
const deps = (store: WorkflowCoordinatorStore, executeStep: WorkflowStepExecutor) => ({
  store, executeStep, resolveWorkspace: async () => ({ ok: true as const, workspace }),
});
const closingOutcome = (store: ReturnType<typeof createInMemoryWorkflowCoordinatorStore>) =>
  [...store.records.values()].find((row) => row.blockId === 'rounds' && !row.frame)?.container?.closing;

describe('workflow loop outcomes', () => {

  it('branches and counts the declared Decision through two nested Groups', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const producer = { blockId: 'outer', scope: { kind: 'current' as const } };
    const path = ['inner', 'judge'];
    const stopWhen = { kind: 'compare' as const, operator: 'eq' as const,
      left: { kind: 'result' as const, producer, path }, right: { kind: 'literal' as const, value: 'stop' } };
    const definition = workflow([{ kind: 'loop', id: 'rounds', repetition: { kind: 'until', maxIterations: 2, stopWhen },
      body: [{ kind: 'group', id: 'outer', body: [{ kind: 'group', id: 'inner', body: [
        { ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] } },
      ] }] }, { kind: 'if', id: 'choose', when: stopWhen,
        then: [{ ...step('matched'), input: [{ kind: 'loop_trailing_count', producer, path, equals: 'stop' }] }],
        otherwise: [step('wrong')] }] }]);
    const json = serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1, definition });
    const parsed = await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1(parseWorkflowDocumentJsonV1(json)));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    const ran: string[] = [];
    const execute: WorkflowStepExecutor = async ({ step: current, beforeInputAdmission, input }) => {
      await beforeInputAdmission();
      ran.push(current.id);
      if (current.id === 'matched') expect(input.values).toEqual([1]);
      return current.id === 'judge'
        ? { kind: 'completed', resultEncoding: 'typed', result: { decision: 'stop', reason: 'ready' } }
        : { kind: 'completed', result: current.id };
    };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(parsed.document.definition)))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(ran).toEqual(['judge', 'matched']);
  });
  it('keeps within-budget siblings when a wider item index exhausts the prompt budget', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const items = Array.from({ length: 11 }, () => null);
    const generate = { ...step('generate'), input: [
      { kind: 'input', name: 'request' },
      { kind: 'item', field: 'index' },
      { kind: 'item', field: 'count' },
    ] satisfies Parameters<typeof materializeWorkflowStepInput>[0]['references'] };
    const sample = await materializeWorkflowStepInput({ document: generate.document, references: generate.input,
      runtime: { inputs: { request: '' }, item: { index: 0, position: 1, count: items.length, value: null },
        async resolveResult() { throw new Error('This step has no result references'); },
        async resolveWorkspace() { throw new Error('This step has no workspace references'); } },
    });
    const request = 'x'.repeat(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES - Buffer.byteLength(sample.text));
    const definition: WorkflowDefinitionV1 = { ...workflow([{ kind: 'loop', id: 'rounds', body: [generate], repetition: {
      kind: 'items', items: { kind: 'literal', value: items }, execution: 'parallel', failurePolicy: 'collect_outcomes',
    } }]), inputs: [{ name: 'request', valueType: 'string', required: true }] };
    const launched: number[] = [];
    const coordinator = createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      expect(params.input.values).toEqual([request, params.item!.index, items.length]);
      launched.push(params.item!.index);
      return { kind: 'completed', result: 'saved a variant' };
    }));

    await expect(coordinator.run({ ...run(definition), inputs: { request } })).resolves.toMatchObject({ state: 'succeeded' });
    expect(launched.sort((a, b) => a - b)).toEqual(items.slice(1).map((_, index) => index));
    expect(store.list().filter(row => row.blockId === 'generate' && row.lifecycle === 'failed')).toMatchObject([
      { reason: 'workflow_input_too_large' },
    ]);
  });

  it('keeps earlier results local to each repeated piece across a skip and coordinator recovery', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = workflow([
      { kind: 'code', id: 'prefix', input: [], timeoutMs: 10_000,
        code: 'return { outcome: "continue", summary: "shared" };' },
      { kind: 'loop', id: 'rounds', repetition: {
        kind: 'items', items: { kind: 'literal', value: ['first', 'second'] },
        execution: 'parallel', failurePolicy: 'collect_outcomes',
      }, body: [
        step('prepare'),
        { ...step('fallback'), runWhen: 'failure' },
        step('middle'),
        { kind: 'code', id: 'combine', input: [], timeoutMs: 10_000,
          code: 'return { outcome: "continue", seen: Object.keys(steps), prefix: steps.prefix.summary, prepare: steps.prepare };' },
        step('finish-work'),
      ] },
    ]);
    const input = run(definition);
    const paused = createDeferred<void>();
    const reclaim = createDeferred<void>();
    const waiting: string[] = [];
    const completed: string[] = [];
    const execute = (restarted: boolean): WorkflowStepExecutor => async params => {
      const item = params.item?.value;
      const name = `${item}/${params.step.id}`;
      if (!restarted && (name === 'first/finish-work' || name === 'second/middle')) {
        waiting.push(name);
        if (waiting.length === 2) paused.resolve();
        await reclaim.promise;
        throw new WorkflowRuntimeInterruption();
      }
      await params.beforeInputAdmission();
      completed.push(name);
      return { kind: 'completed', result: name };
    };
    const coordinator = (restarted: boolean) => createWorkflowCoordinator({
      ...deps(store, execute(restarted)),
      resolveWorkspace: async () => ({
        ok: true, workspace: { ...workspace, directory: process.cwd(), checkoutRootPath: process.cwd() },
      }),
    });

    const first = coordinator(false).run(input);
    await Promise.race([paused.promise, first.then(() => { throw new Error('Workflow settled before both pieces paused'); })]);
    expect(waiting.sort()).toEqual(['first/finish-work', 'second/middle']);
    expect(store.list().filter(row => row.blockId === 'combine' && row.lifecycle === 'completed')).toHaveLength(1);
    reclaim.resolve();
    await expect(first).rejects.toThrow('runtime_interrupted');

    await expect(coordinator(true).run(input)).resolves.toMatchObject({ state: 'succeeded' });
    expect(completed.sort()).toEqual([
      'first/finish-work', 'first/middle', 'first/prepare', 'second/finish-work', 'second/middle', 'second/prepare',
    ]);
    expect(store.list().filter(row => row.blockId === 'fallback').map(row => [row.lifecycle, row.reason]))
      .toEqual([['skipped', 'run_when_false'], ['skipped', 'run_when_false']]);
    expect(store.list().filter(row => row.blockId === 'combine').map(row => row.result)).toEqual([
      { outcome: 'continue', seen: ['prepare', 'middle', 'prefix'], prefix: 'shared', prepare: 'first/prepare' },
      { outcome: 'continue', seen: ['prepare', 'middle', 'prefix'], prefix: 'shared', prepare: 'second/prepare' },
    ]);
  });

  it('starts the first round fresh when a step continues the previous round, then continues it', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const continuing = { ...step('draft'), execution: { conversation: { kind: 'from_step' as const, producer: {
      blockId: 'revise', scope: { kind: 'previous_iteration' as const, loopBlockId: 'rounds' } } } } };
    const definition = workflow([{ kind: 'loop', id: 'rounds', body: [continuing, step('revise')],
      repetition: { kind: 'count', count: { kind: 'literal', value: 3 } } }]);
    expect(validateWorkflowDefinition(definition).issues).toEqual([]);
    const conversations: string[] = [];
    const coordinator = createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'draft') {
        const binding = params.conversationBinding;
        const continued = binding?.kind === 'from_step' ? await params.producerBinding?.resolve(binding.producer) : undefined;
        conversations.push(continued ? `${binding?.kind} ${JSON.stringify(continued.path)}` : String(binding?.kind));
      }
      return { kind: 'completed', result: 'worked' };
    }));

    await expect(coordinator.run(run(definition))).resolves.toMatchObject({ state: 'succeeded' });
    expect(conversations).toEqual(['fresh', expect.stringContaining('from_step'), expect.stringContaining('from_step')]);
    expect(conversations[1]).toContain('revise');
    expect(conversations[2]).not.toBe(conversations[1]);
  });

  it.each([
    { order: 'consumer first', producerFirst: false, roleIds: ['background', 'standing', 'standing'] },
    { order: 'producer first', producerFirst: true, roleIds: ['background', 'standing', 'standing'] },
    { order: 'matching items', producerFirst: false, roleIds: ['standing', 'standing', 'standing'] },
  ])('continues the preceding item after restart ($order)', async ({ producerFirst, roleIds }) => {
    const engine = { kind: 'item', field: 'value' } as const;
    const produce = { ...step('produce'), execution: { conversation: { kind: 'fresh' as const }, engine } };
    const consume = { ...step('consume'), execution: { engine, conversation: { kind: 'from_step' as const,
      producer: { blockId: 'produce', scope: { kind: 'previous_iteration' as const, loopBlockId: 'rounds' } } } } };
    const definition = { ...workflow([{ kind: 'loop', id: 'rounds',
      repetition: { kind: 'items', items: { kind: 'input', name: 'items' }, execution: 'sequential', failurePolicy: 'fail_stop' },
      body: producerFirst ? [produce, consume] : [consume, produce],
    }]), inputs: [{ name: 'items', valueType: 'json', required: true }], roles: [
      { roleId: 'background', name: 'Background', runsAs: { kind: 'background_run', intent: 'task' } },
      { roleId: 'standing', name: 'Standing', runsAs: { kind: 'session' } },
    ].map(role => ({ ...role, instructions: roleInstructionsFromTextV1('Work'),
      engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) } })) };
    const inputs = { items: roleIds.map(role => ({ role })) };
    const initial = run(workflow([]));
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
      context: { source: { kind: 'inline' }, inputs, machineId: workspace.machineId, workspaceTarget: { project: workspace },
        origin: { kind: 'direct' }, executionTarget: initial.executionTarget, authorization: initial.authorization },
      effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const snapshot = WorkflowAcceptedSnapshotV1Schema.parse(JSON.parse(JSON.stringify(accepted.snapshot)));
    const input = { ...snapshot, runId: initial.runId };
    const first = createInMemoryWorkflowCoordinatorStore();
    const seen: unknown[] = [];
    const execute = (restart: boolean): WorkflowStepExecutor => async params => {
      const index = params.item!.index;
      if (!restart && index === 2) throw new Error('restart before third item');
      const binding = params.conversationBinding;
      const producer = binding?.kind === 'from_step' ? await params.producerBinding?.resolve(binding.producer) : undefined;
      const target = params.executionTarget!.kind;
      const targetId = producer?.execution?.kind === 'detached_run' ? producer.execution.runId
        : producer?.execution?.kind === 'session' ? producer.execution.sessionId : undefined;
      seen.push([params.step.id, index, target, targetId]);
      if (params.step.id === 'produce') expect(params.role?.roleId).toBe(roleIds[index]);
      await params.beforeInputAdmission();
      const id = targetId ?? `${params.step.id}-${index}`;
      const localInputId = `${params.step.id}-input-${index}`;
      await params.onInputAccepted(target === 'detached_run'
        ? { kind: 'detached_run', runId: id, localInputId, runtimeSelection: projectWorkflowRetainedRuntimeSelectionV1(params.execution) }
        : { kind: 'session', sessionId: id, localInputId });
      return { kind: 'completed', result: 'worked' };
    };
    await expect(createWorkflowCoordinator(deps(first, execute(false))).run(input)).rejects.toThrow('restart before third item');
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of first.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, execute(true))).run(input)).resolves.toMatchObject({ state: 'succeeded' });
    const firstTarget = roleIds[0] === 'background' ? 'detached_run' : 'session';
    expect(seen).toEqual(roleIds.flatMap((_, index) => {
      const produced = ['produce', index, index === 0 ? firstTarget : 'session', undefined];
      const consumed = ['consume', index, index <= 1 ? firstTarget : 'session', index === 0 ? undefined : `produce-${index - 1}`];
      return producerFirst ? [produced, consumed] : [consumed, produced];
    }));
  });

  it('includes Code and Session results in the next Agent prompt after a Parallel', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = workflow([{
      kind: 'parallel', id: 'checks', failurePolicy: 'fail_stop', branches: [
        { id: 'code-branch', blocks: [{ kind: 'code', id: 'inspect-code', input: [], timeoutMs: 10_000,
          code: 'return { outcome: "continue", report: "Code evidence" };' }] },
        { id: 'session-branch', blocks: [step('inspect-session')] },
      ],
    }, { ...step('summarize'), input: [{ kind: 'result', producer: { blockId: 'checks', scope: { kind: 'current' } }, path: [] }] }]);
    let prompt = '';
    const coordinator = createWorkflowCoordinator({
      ...deps(store, async params => {
        await params.beforeInputAdmission();
        if (params.step.id === 'summarize') prompt = params.input.text;
        return { kind: 'completed', result: 'Session evidence' };
      }),
      resolveWorkspace: async () => ({ ok: true, workspace: { ...workspace, directory: process.cwd(), checkoutRootPath: process.cwd() } }),
    });

    await expect(coordinator.run(run(definition))).resolves.toMatchObject({ state: 'succeeded' });
    expect(prompt).toContain('"displayName":"inspect-session"');
    expect(prompt).toContain('Session evidence');
    expect(prompt).toContain('"displayName":"inspect-code"');
    expect(prompt).toContain('Code evidence');
  });

  it('resolves an earlier parallel loop member by its original index after an earlier member failed', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const authored = workflow([
      { kind: 'loop', id: 'variants', name: 'Variants', repetition: { kind: 'items', execution: 'parallel',
        failurePolicy: 'collect_outcomes', items: { kind: 'literal', value: ['failed', 'saved'] } }, body: [{ ...step('save'), name: 'Save' }] },
      { kind: 'loop', id: 'reviews', name: 'Reviews', repetition: { kind: 'items', execution: 'sequential',
        failurePolicy: 'fail_stop', items: { kind: 'literal', value: [{ variantIndex: 1 }] } },
        body: [{ ...step('read'), name: 'Read', input: [{ kind: 'result', path: [], producer: { blockId: 'save',
          scope: { kind: 'item', loopBlockId: 'variants', index: { kind: 'item', field: 'value', path: ['variantIndex'] } },
        } }] }] },
    ] as WorkflowDefinitionV1['blocks']);
    expect(validateWorkflowDefinition(authored).issues).toEqual([]);
    const outputs: unknown[] = [];
    await expect(createWorkflowCoordinator(deps(store, async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'save' && params.item?.index === 0) return { kind: 'failed', code: 'provider_unavailable' };
      if (params.step.id === 'read') outputs.push(...params.input.values);
      return { kind: 'completed', result: 'saved second variant' };
    })).run(run(authored))).resolves.toMatchObject({ state: 'succeeded' });
    expect(outputs).toEqual(['saved second variant']);
  });
  it('retains a child round bound after live context changes during reclaim', async () => {
    const first = createInMemoryWorkflowCoordinatorStore();
    const childRef = 'builtin:repair';
    const child: WorkflowDefinitionV1 = { ...workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'until', maxIterations: { kind: 'input', name: 'rounds' },
      stopWhen: { kind: 'exists', value: { kind: 'input', name: 'missing' } },
    } }]), inputs: [{ name: 'rounds', valueType: 'number', required: true }, { name: 'missing', valueType: 'boolean', required: false }] };
    const definition = workflow([{ kind: 'workflow', id: 'child', workflowRef: childRef,
      input: { rounds: { kind: 'session_context_field', field: 'goal.tokenBudget' } } }]);
    const selection = { agentTarget, conversation: { kind: 'fresh' as const } };
    const input = { ...run(definition), originSessionId: 'origin', frozenChildren: { [childRef]: child }, materializedLeaves: [
      { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: 'child', kind: 'workflow' as const, childRef, selection, executionTarget: { kind: 'session' as const } },
      { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: childRef, blockId: 'work', kind: 'step' as const, selection, executionTarget: { kind: 'session' as const } },
    ] };
    let contextReads = 0;
    let crash = true;
    const options = (store: typeof first) => ({ ...deps(store, async (params) => {
      if (crash && params.iteration?.index === 1) { crash = false; throw new Error('crash-child'); }
      expect(params.iteration?.count).toBe(2);
      await params.beforeInputAdmission();
      return { kind: 'completed' as const, result: 'worked' };
    }), sessionContext: { resolveSessionContextField: async () => ++contextReads === 1 ? 2 : 5 } });
    await expect(createWorkflowCoordinator(options(first)).run(input)).rejects.toThrow('crash-child');
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of first.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(options(restarted)).run(input)).resolves.toEqual({ state: 'succeeded' });
    expect(contextReads).toBe(1);
    expect(closingOutcome(restarted)).toMatchObject({ outcome: { kind: 'exhausted', rounds: 2 } });
  });
  it('freezes independent child round inputs at each inline admission and reuses them on restart', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const childRef = 'builtin:repair';
    const child: WorkflowDefinitionV1 = { ...workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'until', maxIterations: { kind: 'input', name: 'rounds' },
      stopWhen: { kind: 'exists', value: { kind: 'input', name: 'missing' } },
    } }]), inputs: [{ name: 'rounds', valueType: 'number', required: true }, { name: 'missing', valueType: 'boolean', required: false }],
      finalOutput: outcome };
    const nested = (id: string, rounds: number) => ({ kind: 'workflow' as const, id, workflowRef: childRef,
      input: { rounds: { kind: 'literal' as const, value: rounds } } });
    const definition = workflow([nested('first', 2), nested('second', 3)]);
    const selection = { agentTarget, conversation: { kind: 'fresh' as const } };
    const frozenChildren = { [childRef]: child };
    const materializedLeaves = [
      ...['first', 'second'].map((blockId) => ({ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId, kind: 'workflow' as const, childRef, selection, executionTarget: { kind: 'session' as const } })),
      { authoredWorkspace: { kind: 'inherit' as const }, sourceKey: childRef, blockId: 'work', kind: 'step' as const, selection, executionTarget: { kind: 'session' as const } },
    ];
    let executed = 0;
    const execute: WorkflowStepExecutor = async (params) => {
      executed += 1;
      await params.beforeInputAdmission();
      return { kind: 'completed', result: 'worked' };
    };
    const input = { ...run(definition), frozenChildren, materializedLeaves };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(input)).resolves.toEqual({ state: 'succeeded' });
    expect(executed).toBe(5);
    expect([...store.records.values()].filter((row) => row.blockId === 'rounds' && !row.frame).map((row) => row.container?.closing?.outcome))
      .toEqual([{ kind: 'exhausted', rounds: 2 }, { kind: 'exhausted', rounds: 3 }]);
    expect(child.blocks[0]).toMatchObject({ repetition: { maxIterations: { kind: 'input', name: 'rounds' } } });
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, async () => { throw new Error('replayed effect'); })).run(input))
      .resolves.toEqual({ state: 'succeeded' });
    const invalid = { ...input, definition: workflow([nested('first', 0)]) };
    await expect(createWorkflowCoordinator(deps(createInMemoryWorkflowCoordinatorStore(), async () => { throw new Error('admitted invalid child'); }))
      .run(invalid)).resolves.toMatchObject({ state: 'failed', reason: 'invalid_input' });
  });
  it.each([false, true])('skips a guarded evaluator and keeps repeating (later match: %s)', async (laterMatch) => {
    const { name: _name, ...authored } = setWorkflowBlockOnlyWhen({ name: 'Rounds', ...workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'evaluate', maxIterations: 2, history: 'all',
      evaluator: { ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] } },
    } }]) }, 'judge', {
      kind: 'compare', operator: 'eq',
      left: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
      right: { kind: 'literal', value: 'ready' },
    });
    const json = serializeWorkflowDocumentJsonV1({ kind: 'happier.workflow', version: 1, definition: authored });
    const imported = await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1(parseWorkflowDocumentJsonV1(json)));
    if (!imported.ok) throw new Error(JSON.stringify(imported));
    const store = createInMemoryWorkflowCoordinatorStore();
    const visited: string[] = [];
    const execute: WorkflowStepExecutor = async ({ step: current, iteration, beforeInputAdmission }) => {
      await beforeInputAdmission();
      visited.push(`${current.id}:${iteration?.index}`);
      return { kind: 'completed', resultEncoding: 'typed', result: current.id === 'judge' ? 'stop'
        : laterMatch && iteration?.index === 1 ? 'ready' : 'different' };
    };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(imported.document.definition)))
      .resolves.toEqual({ state: 'succeeded' });
    expect(visited).toEqual(['work:0', 'work:1', ...(laterMatch ? ['judge:1'] : [])]);
    expect([...store.records.values()].filter(row => row.blockId === 'judge').map(row => [row.lifecycle, row.reason]))
      .toEqual([['skipped', 'condition_false'], laterMatch ? ['completed', undefined] : ['skipped', 'condition_false']]);
    expect(closingOutcome(store)?.outcome).toEqual(laterMatch
      ? { kind: 'decision', value: 'stop' } : { kind: 'exhausted', rounds: 2 });
  });

  it('uses the evaluator answer with zero or one optional image across resume', async () => {
    const picture = { serverId: 'server', artifactId: 'picture', revision: { headerVersion: 1, bodyVersion: 1 } };
    const definition = workflow([{ kind: 'loop', id: 'rounds', body: [
      { ...step('work'), result: { kind: 'json', schema: { type: 'object', properties: {
        picture: { type: 'object', properties: {
          serverId: { type: 'string' }, artifactId: { type: 'string' }, revision: { type: 'object' },
        }, required: ['serverId', 'artifactId', 'revision'], additionalProperties: false },
      }, additionalProperties: false } } },
    ], repetition: {
      kind: 'evaluate', maxIterations: 4, history: 'all',
      evaluator: { ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] },
        imageInputs: [{ kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: ['picture'], optional: true }] },
    } }]);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    const request = { ...run(definition), executionTarget: { kind: 'detached_run' as const } };
    const store = createInMemoryWorkflowCoordinatorStore();
    const execute = (interrupt: boolean): WorkflowStepExecutor => async (params) => {
      const index = params.iteration!.index;
      if (params.step.id === 'work' && interrupt && index === 2) throw new Error('restart after two decisions');
      await params.beforeInputAdmission();
      const pictured: Record<string, typeof picture> = index === 1 ? { picture } : {};
      if (params.step.id === 'work') return { kind: 'completed', resultEncoding: 'typed', result: pictured };
      const count = index === 1 ? 1 : 0;
      expect(params.input.imageInputs ?? []).toEqual(count ? [picture] : []);
      if (index === 2) expect(params.input.values).toContainEqual({ kind: 'evaluation_history', evaluations: [
        { decision: 'continue', reason: 'first round' }, 'continue',
      ] });
      return { kind: 'completed', resultEncoding: 'typed', consumedImageCount: params.input.imageInputs?.length ?? 0,
        result: index === 0 ? { decision: 'continue', reason: 'first round' }
          : index === 1 ? 'continue' : { decision: 'stop', reason: 'ready' } };
    };
    await expect(createWorkflowCoordinator(deps(store, execute(true))).run(request))
      .rejects.toThrow('restart after two decisions');
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, execute(false))).run(request)).resolves.toEqual({ state: 'succeeded' });
    expect(closingOutcome(restarted)?.outcome).toEqual({ kind: 'decision', value: 'stop', reason: 'ready' });
    expect([...restarted.records.values()].filter(row => row.blockId === 'judge').map(row => row.result)).toEqual([
      { value: { decision: 'continue', reason: 'first round' }, consumedImageCount: 0 },
      { value: 'continue', consumedImageCount: 1 },
      { value: { decision: 'stop', reason: 'ready' }, consumedImageCount: 0 },
    ]);
  });

  it.each(['done', 'stuck', 'stop', 'legacy_stop'] as const)('records %s, then consumes the outcome after restart', async (terminal) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const legacy = terminal === 'legacy_stop';
    const value = legacy ? 'stop' : terminal;
    const expectedOutcome = { kind: 'decision', value, ...(legacy ? {} : { reason: 'no progress' }) };
    const decisions = value === 'stop' ? ['continue', 'stop'] : ['continue', 'done', 'stuck'];
    const definition = workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'evaluate', maxIterations: 4, history: 'all', evaluator: { ...step('judge'), result: { kind: 'decision', decisions } },
    } }, { kind: 'if', id: 'finished', when: { kind: 'compare', operator: 'eq', left: outcome,
      right: { kind: 'literal', value: expectedOutcome } },
      then: [step('matched')], otherwise: [step('wrong')] }]);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    const executed: string[] = [];
    const execute: WorkflowStepExecutor = async (params) => {
      executed.push(params.step.id);
      await params.beforeInputAdmission();
      if (params.step.id === 'judge' && params.iteration!.index === 2 && !legacy) {
        expect(params.input.values).toContainEqual({ kind: 'evaluation_history', evaluations: [
          { decision: 'continue', reason: 'making progress' }, 'continue',
        ] });
      }
      return { kind: 'completed', resultEncoding: 'typed', result: params.step.id === 'judge'
        ? params.iteration!.index === 2 ? legacy ? 'stop' : { decision: value, reason: 'no progress' }
          : params.iteration!.index === 0 && !legacy ? { decision: 'continue', reason: 'making progress' } : 'continue' : 'worked' };
    };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(definition))).resolves.toEqual({ state: 'succeeded' });
    expect(executed).toEqual(['work', 'judge', 'work', 'judge', 'work', 'judge', 'matched']);
    expect(closingOutcome(store)).toMatchObject({ outcome: expectedOutcome });
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator(deps(restarted, async () => { throw new Error('replayed effect'); })).run(run(definition)))
      .resolves.toEqual({ state: 'succeeded' });
    expect(closingOutcome(restarted)).toEqual(closingOutcome(store));
  });

  it.each(['until', 'evaluate'] as const)('succeeds after %s exhaustion and exposes rounds without replacing iteration results', async (kind) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const repetition = kind === 'until'
      ? { kind, maxIterations: 2, stopWhen: { kind: 'exists' as const, value: { kind: 'input' as const, name: 'missing' } } }
      : { kind, maxIterations: 2, history: 'none' as const, evaluator: { ...step('judge'), result: { kind: 'decision' as const, decisions: ['continue', 'stop'] } } };
    const definition = { ...workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition },
      { ...step('consume'), input: [outcome, { ...outcome, path: [] }] }]),
      inputs: [{ name: 'missing', valueType: 'boolean' as const, required: false }] };
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    const values: unknown[] = [];
    const execute: WorkflowStepExecutor = async (params) => {
      if (params.step.id === 'consume') values.push(...params.input.values);
      await params.beforeInputAdmission();
      return { kind: 'completed', resultEncoding: 'typed', result: params.step.id === 'judge' ? 'continue' : 'worked' };
    };
    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(definition))).resolves.toEqual({ state: 'succeeded' });
    expect(closingOutcome(store)).toMatchObject({ outcome: { kind: 'exhausted', rounds: 2 } });
    expect(values[0]).toEqual({ kind: 'exhausted', rounds: 2 });
    expect(values[1]).toHaveLength(2);
  });

  it.each([2, 24])('reads no descendant lists for a selected outcome from %i rounds', async rounds => {
    const base = createInMemoryWorkflowCoordinatorStore();
    let descendantLists = 0;
    const store: WorkflowCoordinatorStore = {
      ...base,
      listCurrentMembers: async key => {
        const row = await base.read(key);
        if (row?.blockId === 'rounds' && row.container?.kind === 'loop' && row.lifecycle === 'completed') descendantLists++;
        return await base.listCurrentMembers(key);
      },
    };
    const definition = { ...workflow([
      { kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
        kind: 'until', maxIterations: rounds, stopWhen: { kind: 'exists', value: { kind: 'input', name: 'missing' } },
      } },
      { ...step('selected'), input: [outcome] },
      { ...step('whole'), input: [{ ...outcome, path: [] }] },
    ]), inputs: [{ name: 'missing', valueType: 'boolean' as const, required: false }] };
    const observed: { lists: number; values: unknown; prompt: string }[] = [];
    const execute: WorkflowStepExecutor = async params => {
      await params.beforeInputAdmission();
      if (params.step.id === 'selected' || params.step.id === 'whole') {
        observed.push({ lists: descendantLists, values: params.input.values, prompt: params.input.text });
        descendantLists = 0;
      }
      return { kind: 'completed', result: 'work evidence' };
    };

    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(definition))).resolves.toMatchObject({ state: 'succeeded' });
    expect(observed[0]?.values).toEqual([{ kind: 'exhausted', rounds }]);
    expect(observed[1]?.prompt).toContain('"displayName":"work"');
    expect(observed[1]?.prompt).toContain('work evidence');
    expect(observed[1]?.lists).toBeGreaterThan(0);
    expect(observed[0]?.lists).toBe(0);
  });

  it.each([
    { verdicts: ['no_progress', 'no_progress', 'no_progress'], usage: undefined, arm: 2, rounds: 3 },
    { verdicts: ['no_progress'], usage: 100, arm: 1, rounds: 1 },
    { verdicts: ['done'], usage: 100, arm: 0, rounds: 1 },
    { verdicts: ['no_progress', 'progress', 'no_progress', 'no_progress', 'no_progress'], usage: undefined, arm: 2, rounds: 5 },
  ])('stops on deterministic done/budget/strikes $arm after $rounds checks across restart', async ({ verdicts, usage, arm, rounds }) => {
    const first = createInMemoryWorkflowCoordinatorStore();
    const stopWhen: WorkflowCondition = { kind: 'any', conditions: [
      { kind: 'compare', operator: 'eq', left: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'] }, right: { kind: 'literal', value: 'done' } },
      { kind: 'all', conditions: [
        { kind: 'exists', value: { kind: 'session_context_field', field: 'usage.tokensUsed' } },
        { kind: 'exists', value: { kind: 'session_context_field', field: 'goal.tokenBudget' } },
        { kind: 'compare', operator: 'gte', left: { kind: 'session_context_field', field: 'usage.tokensUsed' }, right: { kind: 'session_context_field', field: 'goal.tokenBudget' } },
      ] },
      { kind: 'compare', operator: 'gte', left: { kind: 'loop_trailing_count', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['verdict'], equals: 'no_progress' }, right: { kind: 'literal', value: 3 } },
    ] };
    const definition = workflow([{ kind: 'loop', id: 'rounds', repetition: { kind: 'until', maxIterations: 6, stopWhen },
      body: [{ ...step('check'), result: { kind: 'json', schema: { type: 'object', properties: { verdict: { type: 'string' } }, required: ['verdict'] } } }] }]);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);
    let crash = rounds > 1;
    let checked = 0;
    let restartedConditions = false;
    let restartUsageReads = 0;
    const execute: WorkflowStepExecutor = async (params) => {
      checked += 1;
      await params.beforeInputAdmission();
      return { kind: 'completed', resultEncoding: 'typed', result: { verdict: verdicts[params.iteration!.index]! } };
    };
    const options = (store: typeof first) => ({ ...deps(store, execute), sessionContext: {
      resolveSessionContextField: async (field: string) => {
        if (crash && checked === rounds) { crash = false; throw new Error('crash-before-condition'); }
        if (field === 'goal.tokenBudget') return 100;
        // Late usage must not cause an already committed earlier iteration to
        // choose a different stop before the current iteration's strike check.
        if (restartedConditions && usage === undefined && restartUsageReads++ > 0) return 100;
        if (usage === undefined) throw new WorkflowInputResolutionError('missing_reference');
        return usage;
      },
    } });
    if (crash) {
      await expect(createWorkflowCoordinator(options(first)).run({ ...run(definition), originSessionId: 'origin' })).rejects.toThrow('crash-before-condition');
      const restarted = createInMemoryWorkflowCoordinatorStore();
      for (const [key, row] of first.records) restarted.records.set(key, row);
      restartedConditions = true;
      await expect(createWorkflowCoordinator(options(restarted)).run({ ...run(definition), originSessionId: 'origin' })).resolves.toEqual({ state: 'succeeded' });
      expect(closingOutcome(restarted)).toMatchObject({ outcome: { kind: 'stop_condition', arm } });
    } else {
      await expect(createWorkflowCoordinator(options(first)).run({ ...run(definition), originSessionId: 'origin' })).resolves.toEqual({ state: 'succeeded' });
      expect(closingOutcome(first)).toMatchObject({ outcome: { kind: 'stop_condition', arm } });
    }
    expect(checked).toBe(rounds);
  });

  it.each(['until', 'count'] as const)('checks the exact closing outcome of a completed %s loop', async kind => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const repetition = kind === 'until'
      ? { kind, maxIterations: 2, stopWhen: { kind: 'exists' as const, value: { kind: 'input' as const, name: 'missing' } } }
      : { kind, count: { kind: 'literal' as const, value: 2 } };
    const definition = { ...workflow([
      { kind: 'loop', id: 'rounds', body: [step('work')], repetition },
      { kind: 'if', id: 'check-outcome', when: { kind: 'exists', value: outcome },
        then: [step('present')], otherwise: [step('absent')] },
      { ...step('consume'), input: [{ ...outcome, path: [] }] },
    ]), inputs: [{ name: 'missing', valueType: 'boolean' as const, required: false }] };
    const executed: string[] = [];
    let wholeResult: unknown;
    const execute: WorkflowStepExecutor = async params => {
      await params.beforeInputAdmission();
      executed.push(params.step.id);
      if (params.step.id === 'consume') [wholeResult] = params.input.values;
      return { kind: 'completed', result: 'worked' };
    };

    await expect(createWorkflowCoordinator(deps(store, execute)).run(run(definition))).resolves.toEqual({ state: 'succeeded' });
    expect(wholeResult).toHaveLength(2);
    expect(executed).toEqual(['work', 'work', kind === 'until' ? 'present' : 'absent', 'consume']);
  });

  it('records no arm for a non-any condition and never reevaluates a committed stop', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const definition = workflow([{ kind: 'loop', id: 'rounds', body: [step('work')], repetition: {
      kind: 'until', maxIterations: 2, stopWhen: { kind: 'exists', value: { kind: 'session_context_field', field: 'usage.tokensUsed' } },
    } }]);
    const execute: WorkflowStepExecutor = async (params) => { await params.beforeInputAdmission(); return { kind: 'completed', result: 'worked' }; };
    await expect(createWorkflowCoordinator({ ...deps(store, execute), sessionContext: { resolveSessionContextField: async () => 0 } })
      .run({ ...run(definition), originSessionId: 'origin' })).resolves.toEqual({ state: 'succeeded' });
    expect(closingOutcome(store)).toMatchObject({ outcome: { kind: 'stop_condition' } });
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);
    await expect(createWorkflowCoordinator({ ...deps(restarted, async () => { throw new Error('replayed effect'); }), sessionContext: {
      resolveSessionContextField: async () => { throw new Error('reevaluated stop'); },
    } }).run({ ...run(definition), originSessionId: 'origin' })).resolves.toEqual({ state: 'succeeded' });
  });

  it('reconstructs evaluate-loop history in bounded parallel storage rounds while preserving exact iteration order on resume', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const decisions = ['continue', 'done'] as const;
    const definition = workflow([{
      kind: 'loop',
      id: 'rounds',
      body: [step('work')],
      repetition: {
        kind: 'evaluate',
        maxIterations: 6,
        history: 'all',
        evaluator: { ...step('judge'), result: { kind: 'decision', decisions: [...decisions] } },
      },
    }]);
    expect(validateWorkflowDefinition(definition).valid).toBe(true);

    // Run 4 full iterations (0..3) and interrupt on iteration 4's work step.
    const crashOnRound4: WorkflowStepExecutor = async (params) => {
      if (params.step.id === 'work' && params.iteration!.index === 4) {
        throw new Error('simulated-restart-at-round-4');
      }
      await params.beforeInputAdmission();
      return {
        kind: 'completed',
        resultEncoding: 'typed',
        result: params.step.id === 'judge'
          ? { decision: 'continue', reason: `round-${params.iteration!.index}` }
          : `worked-${params.iteration!.index}`,
      };
    };
    await expect(createWorkflowCoordinator(deps(store, crashOnRound4)).run(run(definition)))
      .rejects.toThrow('simulated-restart-at-round-4');

    // Resume from persisted state into iteration 4 with a concurrency-instrumented store.
    const restarted = createInMemoryWorkflowCoordinatorStore();
    for (const [key, row] of store.records) restarted.records.set(key, row);

    let historyWindowOpen = false;
    let inFlight = 0;
    let maxInFlight = 0;
    let historySequentialRounds = 0;
    const baseReadCurrent = restarted.readCurrent.bind(restarted);
    const measured: WorkflowCoordinatorStore = { ...restarted, readCurrent: async (query) => {
      if (!historyWindowOpen) return await baseReadCurrent(query);
      if (inFlight === 0) historySequentialRounds += 1;
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      // Yield one macrotask so all concurrently launched prior-iteration reads overlap.
      await new Promise<void>(resolve => setTimeout(resolve, 5));
      try {
        return await baseReadCurrent(query);
      } finally {
        inFlight -= 1;
      }
    } };

    // Open the history measurement window right after loop progress is read and close when work starts.
    const observedHistory: unknown[] = [];
    const resumeExecute: WorkflowStepExecutor = async (params) => {
      historyWindowOpen = false;
      await params.beforeInputAdmission();
      if (params.step.id === 'judge' && params.iteration!.index === 4) {
        observedHistory.push(...params.input.values);
        return { kind: 'completed', resultEncoding: 'typed', result: { decision: 'done', reason: 'round-4-done' } };
      }
      return { kind: 'completed', resultEncoding: 'typed', result: `worked-${params.iteration!.index}` };
    };

    const origReadCurrent = measured.readCurrent;
    const observed: WorkflowCoordinatorStore = { ...measured, readCurrent: async (query) => {
      // History reconstruction reads loop body frames (`blockId: 'rounds'` with `parentKey`) and evaluator (`blockId: 'judge'`)
      // for prior indices 0..3 right before iteration 4's body frame executes.
      if (query.blockId === 'rounds' && query.parentKey !== undefined && query.memberOrdinal === '0') historyWindowOpen = true;
      if (query.blockId === 'rounds' && query.parentKey !== undefined && query.memberOrdinal === '4') historyWindowOpen = false;
      return await origReadCurrent(query);
    } };

    await expect(createWorkflowCoordinator(deps(observed, resumeExecute)).run(run(definition)))
      .resolves.toEqual({ state: 'succeeded' });

    expect(observedHistory).toContainEqual({
      kind: 'evaluation_history',
      evaluations: [
        { decision: 'continue', reason: 'round-0' },
        { decision: 'continue', reason: 'round-1' },
        { decision: 'continue', reason: 'round-2' },
        { decision: 'continue', reason: 'round-3' },
      ],
    });
    // 4 prior iterations reconstructed in parallel: 4 concurrent reads in round 1 (frames) + 4 in round 2 (evaluators),
    // so maxInFlight === 4 and total sequential rounds <= 3 (instead of 2*4 = 8 serial rounds).
    expect(maxInFlight).toBe(4);
    expect(historySequentialRounds).toBeLessThanOrEqual(3);
  });
});
