import { describe, expect, it } from 'vitest';
import * as catalog from './catalog.js';
import * as keepGoing from './keepGoing.js';
import { WorkflowGoalConditionV1Schema } from '../workflowGoalConditionsV1.js';
import { ACTION_INVOKE_ACTION_ID_V1, MACHINES_COMMAND_RUN_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { PROJECT_ACTION_INPUT_SCHEMAS_V1 } from '../../actions/projectActionFamily.js';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '../../actions/projectActionIdsV1.js';
import { WORKFLOW_STARTER_EXAMPLES_V1, materializeWorkflowStarterExample, workflowStarterRequiresSession } from './examples.js';
import { validateWorkflowDefinition } from '../workflowValidationV1.js';
import { parseWorkflowDefinitionRefV1 } from '../workflowDefinitionRefV1.js';
import { WorkflowActionLeafV1Schema, WorkflowDefinitionBaseSchema, type WorkflowBlock } from '../workflowV1.js';
import { AutomationTriggerDefinitionInputSchema } from '../../automations/automationTriggerDefinition.js';
import { evaluateAutomationEventFilterV1 } from '../../automations/automationEventV1.js';
import { WorkflowStarterExampleV1Schema, WorkflowStartersListResultV1Schema, WorkflowStartersResolveResultV1Schema } from './starterActionsV1.js';
import { ReviewStartInputSchema, reviewReviewerIdsForStartV1, reviewTryItReviewerIdsForStartV1 } from '../../reviews/reviewStart.js';
import { bindWorkflowActionInputV1 } from '../materializeWorkflowAcceptedSnapshotV1.js';
import { buildReviewStepsWorkflowV1, rebuildReviewStepsWorkflowV1 } from './reviewAndConverge.js';
import { readWorkflowActionFieldTextEncodingV1, renderWorkflowActionTextV1 } from '../workflowActionTextV1.js';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '../../actions/actionCatalog.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { getActionSpec } from '../../actions/actionSpecs.js';
import { InternalTaskTransitionInputSchema } from '../../actions/internalTaskActions.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '../../actions/workflowTriggerActionIds.js';
import { WorkflowTriggerAddRequestV1Schema } from '../triggers/workflowTriggerActionsV1.js';
import { result as resultReference } from './definitionParts.js';
import { DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1 } from '../../inputs/inputTypes.js';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { resolveWorkflowRunStartInputsV1 } from '../workflowStartPreparationV1.js';

const incidentInputs = {
  taskId: 'incident', ownerAccountId: 'task-owner',
  environment: { serverId: 'home', environmentId: 'production' },
  base: 'main', reviewEngine: 'review-engine',
};

function listBlocks(blocks: readonly WorkflowBlock[]): WorkflowBlock[] {
  return blocks.flatMap((block) => {
    if (block.kind === 'parallel') return [block, ...block.branches.flatMap((branch) => listBlocks(branch.blocks))];
    if (block.kind === 'if') return [block, ...listBlocks(block.then), ...listBlocks(block.otherwise)];
    if (block.kind === 'loop') return [block, ...listBlocks(block.body),
      ...(block.repetition.kind === 'evaluate' ? [block.repetition.evaluator] : [])];
    return [block];
  });
}

it('sends the same independent-opinion instruction to an existing Review Session, a Review Run, and a Fresh opinions participant', () => {
  const advice = "Give your own opinion first. Don't write to the other reviewers before that.";
  const { definition } = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({
    target: { kind: 'detached' }, changeType: 'uncommitted', base: { kind: 'none' }, scope: 'repository',
    instructions: 'Inspect the change.', reviewers: [
      { kind: 'session', session: { serverId: 'home', sessionId: 'existing-reviewer' } },
      { kind: 'engine', engineId: 'review-engine' },
    ],
  }), { reviewId: 'review', roundOrdinal: 1 });
  const blocks = listBlocks(definition.blocks);
  const reviewer = blocks.find(block => block.id === 'step-1-reviewer-1');
  const nativeReviewer = blocks.find(block => block.id === 'step-1-reviewer-2');
  const opinions = catalog.resolveBuiltinWorkflowDefinitionV1('fresh-opinions')!.definition;
  const opinion = listBlocks(opinions.blocks).find(block => block.id === 'answer');
  expect(reviewer).toMatchObject({ kind: 'step', document: { text: expect.stringContaining(advice) } });
  expect(nativeReviewer).toMatchObject({ kind: 'action', input: { instructions: { document: { text: expect.stringContaining(advice) } } } });
  expect(opinion).toMatchObject({ kind: 'step', document: { text: expect.stringContaining(advice) } });
});

it('leaves the instruction about other reviewers out of a Review with one reviewer', () => {
  const { definition } = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({
    target: { kind: 'detached' }, changeType: 'uncommitted', base: { kind: 'none' }, scope: 'repository',
    instructions: 'Inspect the change.', reviewers: [{ kind: 'engine', engineId: 'review-engine' }],
  }), { reviewId: 'review', roundOrdinal: 1 });
  expect(JSON.stringify(definition)).not.toContain('other reviewers');
});

describe('Review habit', () => {
  const definition = catalog.resolveBuiltinWorkflowDefinitionV1('review-and-converge')!.definition;
  const ordinaryInputs = {
    reviewSession: { serverId: 'home', sessionId: 'session' },
    reviewers: [{ kind: 'engine', engineId: 'codex' }],
    automaticFixRounds: 2,
  };
  const testers = [{ kind: 'model', targetIds: ['phone'], launch: {
    executionTarget: { serverId: 'home', machineId: 'machine' },
    directory: { kind: 'path', path: '/repo' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    permissionMode: 'read-only',
  } }];
  const app = { url: 'https://example.com' };
  const phone = { targetId: 'phone', kind: 'browser' };
  const desktop = { targetId: 'desktop', kind: 'browser' };
  const tryIt = { targets: [phone, desktop] };
  const boundStart = (blockId: string, inputs: ReturnType<typeof resolveWorkflowRunStartInputsV1>) => {
    const start = listBlocks(definition.blocks).find(block => block.id === blockId);
    if (start?.kind !== 'action') throw new Error('Review start is missing');
    const schema = zodSchemaToJsonSchemaObject(getActionSpec(REVIEW_START_ACTION_ID_V1).inputSchema);
    return bindWorkflowActionInputV1(start.input, { inputs }, start.id, 'run', undefined, schema);
  };

  it.each([true, false])('builds the saved tester roster and keeps strict Try it leaves (has address: %s)', (hasAddress) => {
    const inputs = resolveWorkflowRunStartInputsV1(definition, {
      ...ordinaryInputs, testers, tryIt: { ...tryIt, ...(hasAddress ? { app } : {}) },
    });
    const input = ReviewStartInputSchema.parse(boundStart('review-habit', inputs));
    const reviewId = 'step-1-reviewer-1';
    const testerId = 'step-2-reviewer-1';
    expect(reviewReviewerIdsForStartV1(input)).toEqual([reviewId, testerId]);
    expect(reviewTryItReviewerIdsForStartV1(input)).toEqual([testerId]);

    const skips = hasAddress ? undefined : { [testerId]: true as const };
    const workflow = buildReviewStepsWorkflowV1(input, { reviewId: 'review', roundOrdinal: 1 },
      undefined, undefined, undefined, undefined, undefined, skips);
    const leaves = listBlocks(workflow.definition.blocks);
    const reviewer = leaves.find(block => block.id === reviewId);
    const tester = leaves.find(block => block.id === testerId);
    expect(reviewer?.kind === 'action' && reviewer.input.habitTryIt).toBeUndefined();
    expect(tester?.kind).toBe('step');
    if (tester?.kind !== 'step') throw new Error('Review tester step is missing');
    expect(tester.input[1]).toEqual({ kind: 'literal', value: { kind: 'review_session.v1', reviewerId: testerId,
      ...(hasAddress ? { tryIt: { app, targets: [phone] }, chooseFeatures: true } : {}) } });
    expect(rebuildReviewStepsWorkflowV1({ inputs: workflow.inputs })?.inputs.initialSkippedReviewers).toEqual(skips);
  });

  it('requires the existing Review approval when the habit opens a saved sign-in', () => {
    const approval = getActionSpec(REVIEW_START_ACTION_ID_V1).approvalPolicy?.agentDefaultForInput;
    const signIn = { profileId: 'saved' };
    const habitInput = (target: typeof tryIt & { app?: typeof app; signIn?: typeof signIn }) => {
      const inputs = resolveWorkflowRunStartInputsV1(definition, { ...ordinaryInputs, testers, tryIt: target });
      return ReviewStartInputSchema.parse(boundStart('review-habit', inputs));
    };
    expect(approval?.(habitInput({ ...tryIt, app, signIn }))).toBe(true);
    expect(approval?.(habitInput({ ...tryIt, app }))).toBe(false);
    expect(approval?.(habitInput({ ...tryIt, signIn }))).toBe(false);
  });

  it('keeps an existing saved Review runnable and rejects tester-only habits or a malformed target', () => {
    const inputs = resolveWorkflowRunStartInputsV1(definition, ordinaryInputs);
    const input = ReviewStartInputSchema.parse(boundStart('review', inputs));
    expect(reviewReviewerIdsForStartV1(input)).toEqual(['step-1-reviewer-1']);
    expect(reviewTryItReviewerIdsForStartV1(input)).toEqual([]);
    const bound = boundStart('review-habit', resolveWorkflowRunStartInputsV1(definition, { ...ordinaryInputs, testers, tryIt }));
    expect(ReviewStartInputSchema.safeParse({ ...bound, reviewers: [] }).success).toBe(false);
    expect(ReviewStartInputSchema.safeParse({ ...bound,
      habitTryIt: { testers, tryIt: { ...tryIt, app: { url: 'file:///local' } } } }).success).toBe(false);
    expect(ReviewStartInputSchema.safeParse({ ...bound,
      habitTryIt: { testers: [{ ...testers[0], targetIds: ['missing'] }], tryIt } }).success).toBe(false);
  });
});

describe('Keep going measurement sources', () => {
  const condition = {
    kind: 'measure', id: 'performance: p95', name: 'Checkout latency',
    measure: 'p95', unit: 's', subject: 'checkout', comparator: 'lt', target: '2', precision: 2,
    mustStay: false, proof: 'self',
  } as const;
  const report = { kind: 'reading' } as const;
  const range = { from: 100, to: 200 };
  const action = { pluginId: 'example.measurements', localId: 'latency' };
  const inputs = { deployment: 'production' };
  const reading = {
    kind: 'reading', range,
    binding: { action, inputs, measure: condition.measure, unit: condition.unit, subject: condition.subject,
      granularity: 'hour', rangeInput: 'period' },
  } as const;
  const command = { kind: 'command', input: { command: 'bench checkout', successExitCodes: [0, 3] }, report } as const;
  const script = {
    kind: 'project_script', report,
    input: { workspace: { serverId: 'home', workspaceId: 'work', machineId: 'device', rootPath: '/project' },
      selection: { kind: 'named', name: 'checkout-bench' } },
  } as const;
  const cases = [
    { source: reading, expected: { actionId: ACTION_INVOKE_ACTION_ID_V1, report, input: {
      action: { kind: 'literal', value: action },
      input: { kind: 'literal', value: { ...inputs, period: range } },
      requiredReadOnly: { kind: 'literal', value: true },
    } } },
    { source: command, expected: { actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1, report, input: {
      command: { kind: 'literal', value: 'bench checkout' },
      successExitCodes: { kind: 'literal', value: [0, 3] },
    } } },
    { source: script, expected: { actionId: PROJECT_SCRIPT_RUN_ACTION_ID_V1, report, input: {
      workspace: { kind: 'literal', value: script.input.workspace },
      selection: { kind: 'literal', value: script.input.selection },
    } } },
  ] as const;

  it.each([0, 1, 3])('places %i ordinary source Actions in each check round', (count) => {
    const authored = [condition, ...cases.slice(0, count).map(({ source }, index) => ({
      ...condition, id: `measure ${index}`, source,
    }))];
    const conditions = authored.map(value => WorkflowGoalConditionV1Schema.parse(value));
    const definition = catalog.resolveBuiltinWorkflowDefinitionV1('keep-going')!.definition;
    const goal = { id: 'goal', revision: 'goal-revision', conditions };
    const bound = keepGoing.bindKeepGoingGoalSourcesV1(definition, goal);
    expect(validateWorkflowDefinition(bound).issues).toEqual([]);
    if (count === 0) {
      expect(bound).toBe(definition);
      return;
    }
    const round = bound.blocks[0];
    if (round?.kind !== 'loop') throw new Error('missing_keep_going_round');
    expect(round.body.map(block => block.id)).toEqual(['continue', 'goal-sources', 'check', 'goal-met']);
    const sourceBranch = round.body[1];
    if (sourceBranch?.kind !== 'if') throw new Error('missing_goal_sources');
    expect(sourceBranch).toMatchObject({
      when: { kind: 'compare', operator: 'eq', left: { kind: 'session_context_field', field: 'goal.currentRevision' },
        right: { kind: 'literal', value: goal.revision } },
      otherwise: [],
    });
    const sources = keepGoing.readKeepGoingGoalSourcesV1(conditions);
    expect(sources.map(({ conditionId, blockId }) => [conditionId, blockId])).toEqual(
      cases.slice(0, count).map((_, index) => [`measure ${index}`, `goal-source-${index + 2}`]),
    );
    expect(sourceBranch.then.map(block => block.id)).toEqual(sources.map(source => source.blockId));
    for (const [index, { expected }] of cases.slice(0, count).entries()) {
      expect(sourceBranch.then[index]).toMatchObject({ kind: 'action', onFailure: { then: 'continue' }, ...expected });
    }
    const checker = round.body[2];
    if (checker?.kind !== 'step') throw new Error('missing_goal_check');
    const snapshot = {
      goalId: goal.id, revision: goal.revision, conditions: authored.map(item => ({ ...condition, id: item.id })),
      sources: sources.map(({ conditionId, blockId, source }) => ({ conditionId, blockId,
        ...(source.kind === 'reading' ? { reading: { action, range, measure: condition.measure, subject: condition.subject, unit: condition.unit } } : {}),
      })),
    };
    expect(checker.input[1]).toEqual({ kind: 'literal', value: snapshot });
    expect(keepGoing.KeepGoingGoalSourceSnapshotV1Schema.parse(snapshot)).toEqual(snapshot);
    expect(keepGoing.KeepGoingGoalSourceSnapshotV1Schema.safeParse({ ...snapshot, conditions: authored }).success).toBe(false);
  });

  it('reserves catalog reading custody for Actions constrained to read-only invocation', () => {
    const { expected } = cases[0];
    const leaf = { id: 'measurement', kind: 'action', ...expected };
    expect(WorkflowActionLeafV1Schema.safeParse(leaf).success).toBe(true);
    const { requiredReadOnly: _requiredReadOnly, ...input } = expected.input;
    expect(WorkflowActionLeafV1Schema.safeParse({ ...leaf, input }).success).toBe(false);
    expect(WorkflowActionLeafV1Schema.safeParse({ ...leaf, input, report: undefined }).success).toBe(true);
  });

  it('only accepts declared reports and named Project Scripts for measures', () => {
    expect(WorkflowGoalConditionV1Schema.safeParse({ ...condition, source: command }).success).toBe(true);
    const nativeScript = { ...script.input, selection: { kind: 'native',
      source: { kind: 'native', tool: 'package_script', file: 'package.json', target: 'bench' } } };
    expect(PROJECT_ACTION_INPUT_SCHEMAS_V1[PROJECT_SCRIPT_RUN_ACTION_ID_V1].safeParse(nativeScript).success).toBe(true);
    expect(WorkflowGoalConditionV1Schema.safeParse({ ...condition, source: { ...script, input: nativeScript } }).success).toBe(false);
    for (const source of [
      { ...command, report: undefined },
      { ...reading, binding: { ...reading.binding, inputs: { period: range } } },
      { kind: 'review', round: 'earlier-round' },
    ]) expect(WorkflowGoalConditionV1Schema.safeParse({ ...condition, source }).success).toBe(false);
  });
});

it('withholds the return starter until the editor offers its source choices', () => {
  expect(WORKFLOW_STARTER_EXAMPLES_V1.some(example => example.key === String('move-issue-on-return'))).toBe(false);
});

describe('built-in workflow catalog', () => {
  it('offers a schedulable Hunt through one repository-scoped review admission', () => {
    const entry = catalog.getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:repository-review');
    expect(entry).toBeDefined();
    expect(entry?.requiresOriginSession).toBe(false);
    expect(validateWorkflowDefinition(entry?.definition).issues).toEqual([]);
    const choice = entry?.definition.blocks[0];
    expect(choice?.kind).toBe('if');
    if (choice?.kind !== 'if') throw new Error('missing_hunt_composition');
    for (const branch of [choice.then, choice.otherwise]) expect(branch).toEqual([
      expect.objectContaining({ kind: 'action', actionId: 'review.start', input: expect.objectContaining({
        scope: { kind: 'literal', value: 'repository' }, reviewers: { kind: 'input', name: 'reviewers' },
      }) }),
    ]);
    expect(choice.then[0]).toMatchObject({ input: { steps: { kind: 'input', name: 'steps' } } });
    expect(choice.otherwise[0]).not.toHaveProperty('input.steps');
  });
  it('asks for reviewers by choosing among the engines review.start offers', () => {
    const asking = catalog.getBuiltinWorkflowCatalogV1().flatMap(entry =>
      entry.definition.inputs.filter(definition => definition.name === 'reviewers').map(definition => [entry.id, definition.optionsSourceId]));
    const source = getActionSpec('review.start').inputHints?.fields.find(field => field.path === 'reviewers')?.optionsSourceId;
    expect(source).toBeTruthy();
    expect(asking).toEqual([['builtin:review-and-converge', source], ['builtin:repository-review', source]]);
  });
  // F5 (owner 2026-11-12): each built-in carries its own presentation mark; several share a purpose.
  it('gives every built-in its own mark', () => {
    const icons = catalog.getBuiltinWorkflowCatalogV1().map((entry) => entry.icon);
    expect(icons.every((icon) => typeof icon === 'string' && icon.length > 0)).toBe(true);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it('offers independent implementation worktrees followed by read-only human review', () => {
    const definition = catalog.resolveBuiltinWorkflowDefinitionV1('parallel-implementations')?.definition;
    expect(definition).toBeDefined();
    if (!definition) throw new Error('missing_parallel_implementations');
    expect(validateWorkflowDefinition(definition).issues).toEqual([]);
    const models = definition.inputs.filter(input => input.inputType && 'hostType' in input.inputType
      && input.inputType.hostType === 'agentParticipant');
    expect(models).toHaveLength(3);
    for (const model of models) {
      expect(model.presentation?.description).toEqual({
        key: 'workflows.builtins.parallelImplementations.inputs.modelHelp',
        fallback: 'Choose a model. It works in its own worktree.',
      });
    }
    const implementations = definition.blocks[0];
    expect(implementations?.kind).toBe('parallel');
    if (implementations?.kind !== 'parallel') throw new Error('missing_parallel_branches');
    expect(implementations.branches).toHaveLength(3);
    for (const branch of implementations.branches) {
      expect(branch.blocks).toHaveLength(1);
      expect(branch.blocks[0]).toMatchObject({ kind: 'step', execution: {
        participant: { kind: 'input', name: branch.id },
        workspace: { kind: 'new_worktree', source: { kind: 'original' } },
      } });
    }
    expect(definition.blocks.at(-1)).toMatchObject({ kind: 'step', pauseForReview: true,
      execution: { permissionMode: 'read-only', workspace: { kind: 'project_checkout' } } });
  });
  it('binds round presentation only to the accepted catalog version and originating Discussion', () => {
    const resultDelivery = { kind: 'originating_discussion' as const,
      discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'question', throughSeq: 1 };
    expect(catalog.readWorkflowDiscussionRoundBindingV1({ source: { kind: 'catalog', ref: 'builtin:answer-and-review', version: 1 }, resultDelivery }))
      .toEqual({ discussionId: 'discussion', pattern: 'answer_and_review' });
    for (const source of [
      { kind: 'inline' as const },
      { kind: 'catalog' as const, ref: 'builtin:fresh-opinions', version: 2 },
      { kind: 'catalog' as const, ref: 'plugin:external/fresh-opinions', version: '1' },
      { kind: 'catalog' as const, ref: 'builtin:debate', version: 1 },
    ]) expect(catalog.readWorkflowDiscussionRoundBindingV1({ source, resultDelivery })).toBeUndefined();
    expect(catalog.readWorkflowDiscussionRoundBindingV1({ source: { kind: 'catalog', ref: 'builtin:fresh-opinions', version: 1 } })).toBeUndefined();
  });
  it('binds the review publication to its exact answer, and rejects an unavailable parent', () => {
    const definition = catalog.resolveBuiltinWorkflowDefinitionV1('answer-and-review')!.definition;
    const review = listBlocks(definition.blocks).find(block => block.id === 'review');
    expect(review).toMatchObject({ discussionReplyTo: { blockId: 'answer', scope: { kind: 'outer', levels: 1 } } });
    const invalid = structuredClone(definition);
    const invalidReview = listBlocks(invalid.blocks).find(block => block.id === 'review')!;
    Object.assign(invalidReview, { discussionReplyTo: { blockId: 'missing', scope: { kind: 'outer', levels: 1 } } });
    expect(validateWorkflowDefinition(invalid).issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'missing_reference', blockId: 'review' }),
    ]));
  });
  it('makes built-ins discoverable without a saved Artifact or UI loader', () => {
    expect(catalog.getBuiltinWorkflowCatalogV1().map((entry) => entry.id)).toEqual([
      'builtin:keep-going',
      'builtin:improve-through-experiments',
      'builtin:review-and-converge', 'builtin:plan-with-a-panel', 'builtin:open-a-pull-request',
      'builtin:fresh-opinions', 'builtin:parallel-implementations', 'builtin:answer-and-review', 'builtin:debate', 'builtin:repository-review', 'builtin:review-pull-request',
    ]);
  });

  it('resolves a catalog reference through the canonical parser into a valid portable plan', () => {
    const ref = parseWorkflowDefinitionRefV1('builtin:plan-with-a-panel');
    expect(ref?.kind).toBe('builtin');
    if (ref?.kind !== 'builtin') throw new Error('Expected the canonical builtin arm');
    const resolved = catalog.resolveBuiltinWorkflowDefinitionV1(ref.id);
    expect(resolved?.version).toBe(1);
    expect(validateWorkflowDefinition(resolved?.definition).issues).toEqual([]);
  });

  it('keeps every built-in definition valid when opened for authoring', () => {
    for (const entry of catalog.getBuiltinWorkflowCatalogV1()) {
      const previous = validateWorkflowDefinition(entry.definition);
      const authored = validateWorkflowDefinition(entry.definition, { forAuthoring: true });
      expect(authored.valid, entry.id).toBe(true);
      expect(authored.issues, entry.id).toEqual(previous.issues);
    }
  });

  it('supplies the portable body directly when a consumer duplicates a runnable catalog row', () => {
    const entry = catalog.getBuiltinWorkflowCatalogV1().find((item) => item.id === 'builtin:plan-with-a-panel');
    expect(entry).toHaveProperty('definition');
    const definition: unknown = entry && 'definition' in entry ? entry.definition : undefined;
    expect(WorkflowDefinitionBaseSchema.safeParse(definition).success).toBe(true);
  });

  it.each(['keep-going', 'review-and-converge', 'plan-with-a-panel', 'open-a-pull-request',
    'fresh-opinions', 'parallel-implementations', 'answer-and-review', 'debate', 'repository-review', 'review-pull-request'])('ships a strict, semantically valid %s definition', (id) => {
    const resolved = catalog.resolveBuiltinWorkflowDefinitionV1(id);
    expect(resolved).not.toBeNull();
    expect(WorkflowDefinitionBaseSchema.safeParse(resolved?.definition).success).toBe(true);
    expect(validateWorkflowDefinition(resolved?.definition).issues).toEqual([]);
  });

  it('does not route malformed, plugin or Artifact references as built-ins', () => {
    for (const id of ['plan-with-a-panel ', 'builtin:plan-with-a-panel', 'plugin:example/workflow',
      '00000000-0000-4000-8000-000000000000', 'keep-going-until-done', 'unknown']) {
      expect(catalog.resolveBuiltinWorkflowDefinitionV1(id)).toBeNull();
    }
  });

  it('offers portable examples through Protocol as unsaved seeds', () => {
    const examples = catalog.getWorkflowStarterExamplesV1();
    expect(examples.map((entry) => entry.key)).toEqual([
      'ask-once', 'review-pull-request', 'work-through-each-file', 'repair-until-it-passes', 'triage-an-issue', 'fix-assigned-issue', 'morning-digest', 'deploy-on-push',
      'notify-when-agent-waits', 'daily-summary-in-session', 'memory-upkeep-in-session', 'install-deps-in-worktree', 'test-after-every-turn',
      'check-for-drift', 'run-a-job-on-a-schedule',
      'backup-verify', 'nightly-backups', 'deployment-move', 'deployment-data-move', 'restore-drill', 'daily-health-digest', 'restart-when-needed',
      'investigate-failing-pr-check', 'review-opened-pull-request', 'weekly-dependency-check', 'investigate-new-sentry-issue',
      'daily-self-repair', 'repo-hygiene-sweep', 'work-a-labelled-queue', 'fix-an-incident', 'work-through-a-job',
      'check-first-ci-failure', 'check-first-sentry-regression', 'check-first-deployment-health',
      'check-first-dependency-advisory', 'check-first-flaky-test-evidence',
      'notify-when-session-blocked', 'triage-session-questions', 'summarize-arrived-file',
    ]);
    for (const example of examples) {
      expect(WorkflowDefinitionBaseSchema.safeParse(example.definition).success, example.key).toBe(true);
      expect(validateWorkflowDefinition(example.definition, { forAuthoring: true }).issues, example.key).toEqual([]);
      expect(parseWorkflowDefinitionRefV1(example.key)).toBeNull();
      if (example.key !== 'review-pull-request' && example.key !== 'review-opened-pull-request'
        && example.key !== 'investigate-new-sentry-issue') {
        expect(example.definition.finalOutput, example.key).toBeDefined();
      }
      if (example.key !== 'review-pull-request') {
        expect(catalog.resolveBuiltinWorkflowDefinitionV1(example.key)).toBeNull();
      } else {
        expect(catalog.resolveBuiltinWorkflowDefinitionV1(example.key)?.definition).toEqual(example.definition);
      }
    }
  });

  it('binds only the assigned address into the one Fix handoff', () => {
    const starter = catalog.getWorkflowStarterExamplesV1().find(example => String(example.key) === 'fix-assigned-issue');
    expect(starter?.definition.blocks).toHaveLength(1);
    expect(starter?.eventSeed?.eventRef).toEqual({ pluginId: 'happier.scm.forge.github', localId: 'automation/issue-assigned-v1' });
    const step = starter?.definition.blocks[0];
    if (step?.kind !== 'action') throw new Error('Missing Fix Action');
    expect(step.actionId).toBe('happier.triage/actions/sessions/run-configured-v1');
    const handoff = step.input.handoff;
    if (handoff?.kind !== 'text') throw new Error('Missing authored Fix handoff');
    expect(handoff.input).toEqual([
      { kind: 'input', name: 'assignedIssue' },
      { kind: 'input', name: 'assignmentResponder' },
    ]);
    const entry = {
      entryRef: { source: { pluginId: 'happier.scm.github', localId: 'github-forge' }, kindId: 'issue', collisionScope: 'github:77', entryId: '42' },
      sourceInstanceId: 'github-source',
    };
    const agentChoice = { kind: 'configured' };
    expect(renderWorkflowActionTextV1(handoff.document, 'json', index => [entry, agentChoice][index]))
      .toEqual({ ok: true, value: {
        task: 'fix', configuredActionId: 'fix', context: { kind: 'entry', entry },
        evidence: [{ kind: 'entry', entry }], sessionChoice: { kind: 'new' },
        agentChoice, delivery: 'send',
      } });
  });

  it.each([
    ['check-first-dependency-advisory', 'advisories'],
    ['check-first-flaky-test-evidence', 'flakes'],
  ] as const)('offers %s as a supplied snapshot without a trigger', (key, inputName) => {
    const starter = catalog.getWorkflowStarterExamplesV1().find(example => example.key === key);
    if (!starter) throw new Error(`Missing starter ${key}`);
    expect(starter.triggerSeed).toBeUndefined();
    expect(starter.eventSeed).toBeUndefined();
    expect(starter.definition.inputs).toEqual([{ name: inputName, valueType: 'json', required: true }]);
  });

  it('ships Plan D.3 session-attention starters filtered by attentionKind with check-first fail-closed triage', () => {
    const blocked = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'notify-when-session-blocked');
    const triage = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'triage-session-questions');
    expect(blocked).toBeDefined();
    expect(triage).toBeDefined();
    if (!blocked || !triage) throw new Error('missing_d3_starters');

    expect(workflowStarterRequiresSession(blocked)).toBe(true);
    expect(workflowStarterRequiresSession(triage)).toBe(true);
    expect(WorkflowDefinitionBaseSchema.safeParse(blocked.definition).success).toBe(true);
    expect(validateWorkflowDefinition(blocked.definition).issues).toEqual([]);
    expect(WorkflowDefinitionBaseSchema.safeParse(triage.definition).success).toBe(true);
    expect(validateWorkflowDefinition(triage.definition).issues).toEqual([]);

    const session = { sessionId: 'sess-1', machineId: 'mach-1', serverId: 'srv-1' };
    const resolvedBlocked = WorkflowStartersResolveResultV1Schema.parse(materializeWorkflowStarterExample(blocked, { session }));
    const resolvedTriage = WorkflowStartersResolveResultV1Schema.parse(materializeWorkflowStarterExample(triage, { session }));
    if (resolvedBlocked.status !== 'ready' || resolvedTriage.status !== 'ready') {
      throw new Error('expected_ready_starters');
    }

    expect(AutomationTriggerDefinitionInputSchema.parse(resolvedBlocked.example.trigger)).toMatchObject({
      kind: 'sessionLifecycle',
      events: ['userActionRequired'],
      filter: { v: 1, all: [{ field: '/attentionKind', op: 'eq', value: 'blocked' }] },
    });
    expect(AutomationTriggerDefinitionInputSchema.parse(resolvedTriage.example.trigger)).toMatchObject({
      kind: 'sessionLifecycle',
      events: ['userActionRequired'],
      filter: { v: 1, all: [{ field: '/attentionKind', op: 'eq', value: 'decision' }] },
    });

    expect(validateWorkflowDefinition(resolvedTriage.example.definition).valid).toBe(true);
  });

  it('opens repository hygiene as an editable starter using the existing Hunt definition', () => {
    const example = catalog.getWorkflowStarterExamplesV1().find(entry => entry.key === 'repo-hygiene-sweep');
    expect(example).toBeDefined();
    if (!example) throw new Error('missing_repo_hygiene_sweep');
    expect(WorkflowStartersResolveResultV1Schema.parse(materializeWorkflowStarterExample(example)))
      .toMatchObject({ status: 'ready', example: { definition: catalog.resolveBuiltinWorkflowDefinitionV1('repository-review')!.definition } });
  });

  it('opens the labelled queue with an exact Task label filter and reads the matched Task', () => {
    const example = catalog.getWorkflowStarterExamplesV1().find(entry => entry.key === 'work-a-labelled-queue');
    if (!example) throw new Error('missing_labelled_queue');
    const resolved = WorkflowStartersResolveResultV1Schema.parse(materializeWorkflowStarterExample(example));
    if (resolved.status !== 'ready') throw new Error('labelled_queue_not_ready');
    const { eventSeed } = resolved.example;
    expect(eventSeed?.eventRef).toEqual({ pluginId: 'happier.triage', localId: 'task-labeled' });
    const filter = eventSeed?.initialFilter;
    if (!filter) throw new Error('missing_task_label_filter');
    expect(evaluateAutomationEventFilterV1(filter, { labels: ['help wanted', 'agent-ok'] })).toBe(true);
    expect(evaluateAutomationEventFilterV1(filter, { labels: ['agent-ok-later'] })).toBe(false);
    expect(example.definition.blocks[0]).toMatchObject({
      kind: 'action', actionId: 'tasks.internal.read', input: {
        ownerAccountId: { kind: 'trigger_event', event: eventSeed.eventRef, path: ['task', 'ownerAccountId'] },
        taskId: { kind: 'trigger_event', event: eventSeed.eventRef, path: ['task', 'taskId'] },
      },
    });
  });

  it('opens incident repair with a named investigation, independent review and worktree pull request', () => {
    const example = catalog.getWorkflowStarterExamplesV1().find(entry => entry.key === 'fix-an-incident');
    if (!example) throw new Error('missing_incident_repair');
    const leaves = listBlocks(example.definition.blocks);
    expect(leaves.find(block => block.id === 'investigate')).toMatchObject({
      kind: 'step', execution: { permissionMode: 'read-only',
        conversation: { kind: 'from_step', producer: { blockId: 'acquire-work-session', scope: { kind: 'outer', levels: 1 } } } },
    });
    const review = leaves.find(block => block.kind === 'action' && block.actionId === 'review.start');
    if (review?.kind !== 'action' || review.input.reviewers?.kind !== 'text') throw new Error('missing_incident_review');
    const reviewers = renderWorkflowActionTextV1(review.input.reviewers.document, 'json', () => 'review-engine');
    expect(reviewers.ok).toBe(true);
    if (!reviewers.ok) throw new Error('invalid_incident_reviewers');
    const sourceSession = { serverId: 'home', sessionId: 'incident-session' };
    expect(ReviewStartInputSchema.parse({ reviewers: reviewers.value, sourceSession, instructions: 'Challenge the diagnosis' }))
      .toMatchObject({ sourceSession, reviewers: [{ kind: 'engine', engineId: 'review-engine', includeSessionTranscript: true }] });
    expect(review.input.sourceSession).toEqual({ kind: 'session',
      producer: { blockId: 'acquire-work-session', scope: { kind: 'outer', levels: 1 } },
    });
    expect(example.definition.inputs.map(input => input.name)).not.toContain('sourceSession');
    expect(leaves.find(block => block.id === 'open-pr')).toMatchObject({
      kind: 'action', actionId: 'scm.pullRequest.openOrReuse', input: {
        cwd: { kind: 'workspace', producer: { blockId: 'fix' }, field: 'directory' },
      },
    });
    expect(example.definition.finalOutput).toMatchObject({ producer: { blockId: 'work' }, path: ['open-pr', 'returnedReport'] });
  });

  it('uses the selected Environment and its Project Source for the incident handoff', () => {
    const example = catalog.getWorkflowStarterExamplesV1().find(entry => entry.key === 'fix-an-incident');
    if (!example) throw new Error('missing_incident_repair');
    expect(example.definition.inputs).toContainEqual(expect.objectContaining({
      name: 'environment', valueType: 'json', required: true,
      optionsSourceId: DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1,
    }));
    expect(example.definition.inputs.map(field => field.name)).not.toContain('projectSourceId');
    expect(example.definition.blocks.find(block => block.id === 'read-environment')).toMatchObject({
      actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
      input: { serverId: { kind: 'input', name: 'environment', path: ['serverId'] },
        environmentId: { kind: 'input', name: 'environment', path: ['environmentId'] } },
    });
  });

  it.each([undefined, Date.UTC(2027, 0, 15, 12)])('arms the incident CI follow-up with deadline %s', scheduledAt => {
    const example = catalog.getWorkflowStarterExamplesV1().find(entry => entry.key === 'fix-an-incident');
    if (!example) throw new Error('missing_incident_repair');
    const resolved = WorkflowStartersResolveResultV1Schema.parse(materializeWorkflowStarterExample(example));
    if (resolved.status !== 'ready') throw new Error('incident_starter_not_resolved');
    const leaves = listBlocks(resolved.example.definition.blocks);
    const watch = leaves.find(block => block.id === (scheduledAt === undefined ? 'watch-ci-without-deadline' : 'watch-ci'));
    if (watch?.kind !== 'action' || watch.input.target?.kind !== 'literal' || watch.input.trigger?.kind !== 'text') {
      throw new Error('missing_incident_ci_follow_up');
    }
    const launchInputs = resolveWorkflowRunStartInputsV1(example.definition,
      scheduledAt === undefined ? incidentInputs : { ...incidentInputs, watchCiDeadlineMs: scheduledAt });
    expect(launchInputs.watchCiDeadlineMs).toBe(scheduledAt);
    const deadlineProvided = { kind: 'exists', value: { kind: 'input', name: 'watchCiDeadlineMs', path: [] } };
    expect(watch.onlyWhen?.kind === 'all' && watch.onlyWhen.conditions).toContainEqual(
      scheduledAt === undefined ? { kind: 'not', condition: deadlineProvided } : deadlineProvided);
    expect(watch.input).toMatchObject({
      lifetimeSession: { kind: 'object', fields: { sessionId: {
        kind: 'session', field: 'sessionId', producer: { blockId: 'acquire-work-session', scope: { kind: 'outer', levels: 1 } },
      } } },
    });
    expect(watch.input.trigger.input).toEqual([
      resultReference('open-pr', ['pullRequest', 'provider', 'nameWithOwner']),
      resultReference('open-pr', ['pullRequest', 'number']),
      ...(scheduledAt === undefined ? [] : [{ kind: 'input', name: 'watchCiDeadlineMs', path: [] }]),
    ]);
    const schema = freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(WORKFLOW_TRIGGER_ADD_ACTION_ID)))!.inputSchema;
    const trigger = renderWorkflowActionTextV1(watch.input.trigger.document, readWorkflowActionFieldTextEncodingV1(schema, 'trigger'),
      index => ['acme/app', 42, scheduledAt][index]);
    if (!trigger.ok) throw new Error('incident_ci_follow_up_trigger_did_not_render');
    const armed = WorkflowTriggerAddRequestV1Schema.parse({ target: watch.input.target.value,
      lifetimeSession: { sessionId: 'incident-session' }, inputs: { prUrl: 'https://github.com/acme/app/pull/42' },
      trigger: trigger.value });
    expect(armed.trigger).toEqual({ kind: 'ciFailed', enabled: true, pullRequest: { repository: 'acme/app', number: 42 },
      ...(scheduledAt === undefined ? {} : { deadline: { kind: 'once', scheduledAt } }) });
    expect(armed).toMatchObject({
      target: { kind: 'inline', definition: {
        defaults: { conversation: { kind: 'origin_session' } }, blocks: [{ kind: 'step', input: [{ kind: 'input', name: 'prUrl' }] }],
      } },
    });
  });

  it('accepts a real Task without requiring an issue ID at launch', () => {
    const example = catalog.getWorkflowStarterExamplesV1().find(entry => entry.key === 'fix-an-incident')!;
    const taskEntry = { source: { pluginId: 'happier.triage', localId: 'internal' },
      entryId: 'incident', kindId: 'task', collisionScope: 'account:task-owner' };
    expect(resolveWorkflowRunStartInputsV1(example.definition, {
      ...incidentInputs, taskEntry,
    })).toMatchObject({ taskEntry });
    expect(listBlocks(example.definition.alwaysAtEnd ?? []).find(block => block.id === 'read-task-origin')).toMatchObject({
      actionId: 'happier.triage/actions/tasks/read-origin-error-v1',
      input: { entryRef: { kind: 'input', name: 'taskEntry' } },
    });
  });

  it.each(['work-a-labelled-queue', 'fix-an-incident', 'work-through-a-job'] as const)('names every input a person fills in for %s', key => {
    const starter = catalog.getWorkflowStarterExamplesV1().find(example => example.key === key)!;
    // `taskEntry` is structured: the start from a Task fills it and no form asks for it.
    const asked = starter.definition.inputs.filter(field => field.name !== 'taskEntry');
    expect(asked.filter(field => field.presentation?.title === undefined).map(field => field.name)).toEqual([]);
  });

  it.each(['work-a-labelled-queue', 'fix-an-incident'] as const)('offers opt-in Task result posting in %s', key => {
    const example = catalog.getWorkflowStarterExamplesV1().find(entry => entry.key === key);
    if (!example) throw new Error('missing_task_workflow');
    expect(example.definition.inputs.find(input => input.name === 'postResult')).toMatchObject({
      valueType: 'boolean', required: false, default: false,
    });
  });

  it.each(['work-a-labelled-queue', 'fix-an-incident'] as const)(
    'binds %s to one acquired Session and clears the exact Task claim on the no-PR path', (key) => {
      const example = catalog.getWorkflowStarterExamplesV1().find(entry => entry.key === key);
      if (!example) throw new Error('missing_task_workflow');
      const { definition } = example;
      const leaves = listBlocks([...definition.blocks, ...(definition.alwaysAtEnd ?? [])]);
      const producer = { blockId: 'acquire-work-session', scope: { kind: 'current' } };
      const conversation = { kind: 'from_step', producer };
      const workingConversation = { kind: 'from_step', producer: { ...producer, scope: { kind: 'outer', levels: 1 } } };
      expect(leaves.find(block => block.id === producer.blockId)).toMatchObject({
        kind: 'step', inputMode: 'none', execution: { workspace: { kind: 'new_worktree', source: { kind: 'original' } } },
      });
      expect(leaves.find(block => block.id === 'fix')).toMatchObject({ kind: 'step', execution: { conversation: workingConversation } });
      expect(leaves.find(block => block.id === 'open-pr')).toMatchObject({ execution: { conversation: workingConversation } });
      const take = leaves.find(block => block.id === 'take-task');
      expect(take).toMatchObject({
        kind: 'action', actionId: 'tasks.internal.transition', execution: { conversation },
        input: { expectedVersion: resultReference('read-task', ['todo', 'version']), claim: { kind: 'literal', value: { kind: 'take' } } },
      });
      expect(leaves.indexOf(take!)).toBeLessThan(leaves.findIndex(block => block.id === 'fix'));
      expect(definition.alwaysAtEnd).toMatchObject([{ kind: 'if', id: 'settle-task',
        when: { kind: 'all', conditions: [
          { kind: 'exists', value: resultReference('take-task', ['todo', 'version']) },
          { kind: 'exists', value: resultReference('acquire-work-session') },
          ...(key === 'fix-an-incident' ? [{ kind: 'exists', value: resultReference('read-environment', ['environment', 'projectSourceId']) }] : []),
        ] }, then: [{
        kind: 'if', when: { kind: 'exists', value: resultReference('work', ['open-pr', 'pullRequest', 'url'], { kind: 'outer', levels: 1 }) },
        otherwise: [{ id: 'release-task', input: {
          expectedVersion: expect.objectContaining({ producer: { blockId: 'take-task', scope: { kind: 'outer', levels: 2 } }, path: ['todo', 'version'] }),
          claim: { kind: 'literal', value: { kind: 'release' } },
          taskId: expect.any(Object), ownerAccountId: expect.any(Object), state: { kind: 'literal', value: 'unstarted' },
        } }, { kind: 'finish', outcome: 'no_work', onlyWhen: {
          kind: 'compare', operator: 'eq', left: resultReference('release-task', ['status']),
          right: { kind: 'literal', value: 'applied' },
        } }],
      }] }]);
      const finish = leaves.find(block => block.id === 'finish-task');
      if (finish?.kind !== 'action' || finish.input.claim?.kind !== 'text') throw new Error('missing_task_finish_claim');
      expect(finish).toMatchObject({ execution: { conversation: {
        kind: 'from_step', producer: { ...producer, scope: { kind: 'outer', levels: 2 } },
      } }, input: {
        expectedVersion: resultReference('take-task', ['todo', 'version'], { kind: 'outer', levels: 2 }),
        state: { kind: 'literal', value: 'ready_for_review' },
      } });
      const schema = zodSchemaToJsonSchemaObject(InternalTaskTransitionInputSchema, { target: 'draft-7', reused: 'ref' });
      const url = 'https://github.com/example/repository/pull/42';
      const issueId = 'sentry-issue-55';
      const sentryIssueRef = { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
        collisionScope: 'sentry-organization', entryId: issueId };
      const incident = key === 'fix-an-incident';
      const pr = resultReference('work', ['open-pr', 'pullRequestRef'], { kind: 'outer', levels: 2 });
      const prRef = { url, headSha: 'a'.repeat(40) };
      const deployTo = { environmentId: 'production', projectSourceId: 'service-source' };
      expect(finish.input.claim.input).toEqual(incident ? [pr,
        resultReference('read-task-origin', ['originError', 'entryRef']),
        { kind: 'input', name: 'environment', path: ['environmentId'] },
        resultReference('read-environment', ['environment', 'projectSourceId'], { kind: 'outer', levels: 2 })] : [pr]);
      const rendered = renderWorkflowActionTextV1(finish.input.claim.document, readWorkflowActionFieldTextEncodingV1(schema, 'claim'),
        index => [prRef, sentryIssueRef, deployTo.environmentId, deployTo.projectSourceId][index]);
      expect(rendered).toEqual({ ok: true, value: { kind: 'result', finish: {
        kind: incident ? 'leave_in_review' : 'mark_completed_on_merge', prRef, ...(incident ? { sentryIssueRef, deployTo } : {}),
      } } });
      if (incident) {
        const withoutIssue = leaves.find(block => block.id === 'finish-task-without-issue');
        if (withoutIssue?.kind !== 'action' || withoutIssue.input.claim?.kind !== 'text') throw new Error('missing_unlinked_handoff');
        expect(withoutIssue.onlyWhen).toEqual({ kind: 'not', condition: finish.onlyWhen });
        expect(renderWorkflowActionTextV1(withoutIssue.input.claim.document,
          readWorkflowActionFieldTextEncodingV1(schema, 'claim'), () => ({ url }))).toEqual({
          ok: true, value: { kind: 'result', finish: { kind: 'leave_in_review', prRef: { url } } },
        });
      }
    },
  );

  it('carries deferred Event setup through the list and resolve Actions without fabricating a configured trigger', () => {
    const { examples } = WorkflowStartersListResultV1Schema.parse({ examples: catalog.getWorkflowStarterExamplesV1() });
    for (const [key, pluginId, localId] of [
      ['investigate-failing-pr-check', 'happier.scm.forge.github', 'automation/pull-request-checks-failed-v1'],
      ['review-opened-pull-request', 'happier.scm.forge.github', 'automation/pull-request-lifecycle-v1'],
      ['investigate-new-sentry-issue', 'happier.sentry', 'issue-transition'],
    ] as const) {
      const example = WorkflowStarterExampleV1Schema.parse(examples.find(entry => entry.key === key));
      const resolved = WorkflowStartersResolveResultV1Schema.parse(materializeWorkflowStarterExample(example));
      expect(resolved).toMatchObject({ status: 'ready', example: { eventSeed: { eventRef: { pluginId, localId }, setupInput: {} } } });
      expect(resolved).not.toHaveProperty('example.trigger');
      if (key === 'review-opened-pull-request') {
        expect(resolved).toHaveProperty('example.eventSeed.initialFilter', {
          v: 1, all: [{ field: '/pullRequest/action', op: 'eq', value: 'opened' }],
        });
      }
    }
  });

  it('seeds notification and test habits with the actual lifecycle events, rather than only example bodies', () => {
    const examples = catalog.getWorkflowStarterExamplesV1();
    const notify = examples.find((entry) => entry.key === 'notify-when-agent-waits');
    const tests = examples.find((entry) => entry.key === 'test-after-every-turn');
    expect(notify).toMatchObject({ triggerSeed: { kind: 'sessionLifecycle', enabled: true,
      events: ['userActionRequired'], policy: { kind: 'everyMatch' } },
      definition: { blocks: [
        { kind: 'action', actionId: 'session.status.get' },
        {
          kind: 'if',
          then: [{ kind: 'action', actionId: 'notifications.notify_me' }],
          otherwise: [{ kind: 'finish', outcome: 'no_work', summary: { kind: 'literal', value: 'The request is already answered.' } }],
        },
      ] } });
    expect(tests).toMatchObject({ triggerSeed: { kind: 'sessionLifecycle', enabled: true,
      events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'], policy: { kind: 'everyMatch' } },
      definition: { blocks: [{ kind: 'action', actionId: 'machines.command.run', input: { command: { kind: 'literal' } } }] } });
  });

  it('makes the daily summary a session conversation and installation a real new-worktree command', () => {
    const examples = catalog.getWorkflowStarterExamplesV1();
    expect(examples.find((entry) => entry.key === 'daily-summary-in-session')).toMatchObject({
      triggerSeed: { kind: 'schedule', enabled: true, schedule: { kind: 'cron', everyMs: null } },
      definition: { defaults: { conversation: { kind: 'origin_session' } }, blocks: [{ kind: 'step' }] },
    });
    const install = examples.find((entry) => entry.key === 'install-deps-in-worktree');
    expect(install).toMatchObject({ definition: { blocks: [{ kind: 'action', actionId: 'machines.command.run',
      input: { command: { kind: 'literal' } }, execution: { workspace: { kind: 'new_worktree', source: { kind: 'original' } } } }] } });
    expect(install).not.toHaveProperty('triggerSeed');
  });

  it('preserves authored block names when built-ins and starter examples cross the definition boundary', () => {
    const seeds = [
      ...catalog.getBuiltinWorkflowCatalogV1().map((entry) => ({ key: entry.id, definition: entry.definition })),
      ...catalog.getWorkflowStarterExamplesV1(),
    ];
    for (const seed of seeds) {
      const authoredBlocks = listBlocks(seed.definition.blocks);
      const parsed = WorkflowDefinitionBaseSchema.parse(JSON.parse(JSON.stringify(seed.definition)));
      const parsedBlocks = listBlocks(parsed.blocks);
      for (const [index, block] of authoredBlocks.entries()) {
        const name = 'name' in block ? block.name : undefined;
        expect(name, `${seed.key}/${block.id}`).toEqual(expect.any(String));
        expect(name, `${seed.key}/${block.id}`).toBeTruthy();
        expect(parsedBlocks[index], `${seed.key}/${block.id}`).toMatchObject({ id: block.id, name });
      }
    }
  });
});

describe('workflow starter lifecycle subjects', () => {
  const lifecycle = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'notify-when-agent-waits')!;
  it('binds the selected Session using its portable Home identity', () => {
    const selection = materializeWorkflowStarterExample(lifecycle, {
      session: { sessionId: 'session-one', machineId: 'machine-one', serverId: 'home-one' },
    });
    expect(selection.status).toBe('ready');
    if (selection.status !== 'ready') throw new Error('Expected a bound lifecycle starter');
    expect(AutomationTriggerDefinitionInputSchema.parse(selection.example.trigger)).toMatchObject({
      kind: 'sessionLifecycle', subject: { kind: 'session', serverId: 'home-one', sessionId: 'session-one' },
    });
    expect(selection.example.trigger).not.toHaveProperty('sourceSessionId');
  });
  it('requires the Session Home before binding a lifecycle source', () => {
    expect(materializeWorkflowStarterExample(lifecycle, {
      session: { sessionId: 'session-one', machineId: 'machine-one' },
    })).toEqual({ status: 'requires_session' });
  });
});

describe('workflow starter schedules without a Session', () => {
  const byKey = (key: string) => WORKFLOW_STARTER_EXAMPLES_V1.find((entry) => entry.key === key)!;
  it.each([undefined, { sessionId: 'session-once', machineId: 'machine-once' }])(
    'materializes an absolute schedule without adding timezone fields (Session: %j)', (session) => {
      const schedule = { kind: 'once' as const, scheduledAt: 1_800_000_000_000 };
      const selection = materializeWorkflowStarterExample({ ...byKey('nightly-backups'),
        triggerSeed: { kind: 'schedule', enabled: true, schedule } }, { session, timezone: 'Europe/Zurich' });
      expect(selection.status).toBe('ready');
      if (selection.status !== 'ready') throw new Error('Expected a ready absolute schedule');
      expect(AutomationTriggerDefinitionInputSchema.parse(selection.example.trigger)).toEqual({
        kind: 'schedule', enabled: true, schedule,
      });
    });
  it.each([['nightly-backups', '0 2 * * *'], ['run-a-job-on-a-schedule', '0 3 * * *'],
    ['weekly-dependency-check', '0 9 * * 1']] as const)(
    '%s opens with its schedule off, needing no Session', (key, scheduleExpr) => {
      const selection = materializeWorkflowStarterExample(byKey(key), { timezone: 'Europe/Zurich' });
      expect(workflowStarterRequiresSession(byKey(key))).toBe(false);
      expect(selection).toMatchObject({ status: 'ready', example: { trigger: { kind: 'schedule', enabled: false,
        schedule: { kind: 'cron', scheduleExpr, everyMs: null, timezone: 'Europe/Zurich' } } } });
      expect(selection).not.toHaveProperty('example.sessionTarget');
    });
  it('still asks for a Session when the template runs in one', () => {
    for (const key of ['daily-summary-in-session', 'memory-upkeep-in-session', 'notify-when-agent-waits']) {
      expect(workflowStarterRequiresSession(byKey(key))).toBe(true);
      expect(materializeWorkflowStarterExample(byKey(key)).status).toBe('requires_session');
    }
  });

  it('ships the summarize-arrived-file folder-arrival starter with typed tool-free decisionMode', () => {
    const starter = byKey('summarize-arrived-file');
    expect(starter).toBeDefined();
    expect(starter.eventSeed).toMatchObject({
      eventRef: {
        pluginId: 'happier.machine.services',
        localId: 'folder-file-arrived',
      },
      setupInput: {},
    });
    expect(validateWorkflowDefinition(starter.definition).issues).toEqual([]);
    const parsed = WorkflowDefinitionBaseSchema.parse(starter.definition);
    const blocks = listBlocks(parsed.blocks);
    const decisionStep = blocks.find(
      (block) => block.kind === 'step' && block.decisionMode?.kind === 'choice',
    );
    expect(decisionStep).toBeDefined();
    if (decisionStep?.kind !== 'step') throw new Error('Expected decision step');
    expect(decisionStep.decisionMode).toEqual({
      kind: 'choice',
      choices: ['urgent', 'normal', 'ignore'],
    });
    expect(blocks.some((block) => block.kind === 'if')).toBe(true);
  });
});
