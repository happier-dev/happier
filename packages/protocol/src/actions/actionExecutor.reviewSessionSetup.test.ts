import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor } from './actionExecutor.js';
import { startExecutionRunWithSelectionV1 } from './executor/executionRuns.js';
import { dispatchReviewDispatch2 } from './executor/review/dispatch.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './executor/types.js';
import { createInMemoryReviewRecordPortV1 } from '../reviews/reviewArtifactV1.testkit.js';
import { ReviewStartInputSchema } from '../reviews/reviewStart.js';
import type { ResolvedRoleV1 } from '../prompts/roles/rolesV1.js';
import { WorkflowRunStartRequestV1Schema } from '../workflows/actionsV1.js';
import { resolveWorkflowActionFieldBinding } from '../../../../apps/cli/src/daemon/workflows/input.js';
import { readWorkflowActionFieldTextEncodingV1 } from '../workflows/workflowActionTextV1.js';

const OWN = 'agent:happier.agent.codex/codex';
const OTHER = 'agent:happier.agent.claude/claude';
const modelSelection = { agentTargetKey: OWN, providerConnectionId: 'session-provider', modelId: 'session-model' };
const connectedServices = { v: 2 as const, bindingsByServiceId: {
  'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'session-account' } } };
const setup = { agentTargetKey: OWN, roleIds: [], selection: { status: 'applied' as const, backendTarget: OWN, modelId: 'session-model',
  modelSelection, connectedServices, reasoningEffort: { optionId: 'reasoning_effort', value: 'high' } } };
type SessionSetup = Awaited<ReturnType<NonNullable<ActionExecutorDeps['readReviewSessionSetup']>>>;
const filled = { modelSelection, connectedServices,
  sessionConfigOptionOverrides: { overrides: { reasoning_effort: { value: 'high' } } } };
const automatic: ActionExecutorContext = { surface: 'agent', actionCaller: { kind: 'workflowRun', runId: 'habit-run', workflowId: 'habit',
  authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
  externalActionTarget: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/repo' } } };
const byHand: ActionExecutorContext = { surface: 'ui', actionCaller: { kind: 'host' },
  externalActionTarget: { kind: 'machine', machineId: 'machine', project: { machineId: 'machine', directory: '/repo' } } };

/** Runs one Review start; the Session reader, the Workflow start and the Run host are the boundaries. */
async function startReview(input: Readonly<Record<string, unknown>>, context: ActionExecutorContext, session: SessionSetup) {
  const records = createInMemoryReviewRecordPortV1();
  const rounds = vi.spyOn(records, 'start');
  const readReviewSessionSetup = vi.fn(async (_args: Readonly<{ sessionId: string }>) => session);
  const runs: Record<string, unknown>[] = [];
  const workflows: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>[] = [];
  const deps: ActionExecutorDeps = { reviewRecords: () => records, readReviewSessionSetup,
    resolveApiTokenGrantSessionMachineId: async () => 'machine',
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine' }),
    reviewEnginesList: async () => ({ items: [OWN, OTHER].map(value => ({ engineId: value, value, label: value, enabled: true, capabilities: { structuredNarration: false } })) }),
    executionRunStart: async (_sessionId, request) => {
      runs.push(request);
      return { runId: 'reviewer-run', callId: 'call', sidechainId: 'sidechain' };
    },
    workflowAction: async invocation => {
      workflows.push(WorkflowRunStartRequestV1Schema.parse(invocation.input));
      return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
    },
  };
  const executor = createActionExecutor(deps);
  const start = async (request: Readonly<Record<string, unknown>>, ctx: ActionExecutorContext) => {
    const data = ReviewStartInputSchema.parse(request);
    return await dispatchReviewDispatch2({ actionId: 'review.start', deps, ctx, data, parsed: { data }, workflowSessionScope: null,
      executeHostChild: (actionId, childInput, childContext) => executor.execute(actionId, childInput, childContext),
      startExecutionRunWithSelection: (...args) => startExecutionRunWithSelectionV1(deps, ...args) });
  };
  const result = await start({ sessionId: 'session', cwd: '/repo', scope: 'repository', instructions: 'Find defects.', ...input }, context);
  /** What the reviewer steps of the started Review name, in roster order. */
  const steps = () => {
    const request = workflows[0];
    if (request?.source.kind !== 'inline') throw new Error(`Expected the composed Review: ${JSON.stringify(result)}`);
    const { definition } = request.source;
    return { inputs: request.inputs ?? {}, leaves: definition.blocks.flatMap(block => block.kind === 'parallel'
      ? block.branches.flatMap(branch => branch.blocks) : []) };
  };
  const runStep = async (index: number, reviewRound: { reviewId: string; roundOrdinal: number }) => {
    const { inputs, leaves } = steps();
    const leaf = leaves[index];
    if (leaf?.kind !== 'action') throw new Error('Expected a reviewer Action');
    const prepared: Record<string, unknown> = { reviewRound, retryFromRuns: { [leaf.id]: null }, newRoundCostConsent: false };
    const leafInput = Object.fromEntries(await Promise.all(Object.entries(leaf.input ?? {}).map(async ([key, binding]) =>
      [key, await resolveWorkflowActionFieldBinding(binding, { inputs,
        resolveResult: async () => prepared as never,
        resolveWorkspace: async () => { throw new Error('No workspace reference'); },
      }, undefined, readWorkflowActionFieldTextEncodingV1(null, key))])));
    return await start(leafInput, automatic);
  };
  return { result, rounds, readReviewSessionSetup, runs, steps, runStep };
}
const own = { kind: 'engine', engineId: OWN };
const reviewersOf = (started: Awaited<ReturnType<typeof startReview>>) => {
  const review = started.steps().inputs.reviewInput as { reviewers: unknown[] };
  return review.reviewers;
};

describe('a reviewer that is the Session\'s own Agent', () => {
  it('runs an automatic Review on the Session\'s Provider, model and accounts', async () => {
    const started = await startReview({ reviewers: [own] }, automatic, setup);
    expect(started.result, JSON.stringify(started.result)).toMatchObject({ ok: true });
    expect(started.runs).toHaveLength(1);
    expect(started.runs[0]).toMatchObject(filled);
  });

  it.each([['shared', undefined, 'medium'], ['reviewer', 'low', 'low']] as const)(
    'uses %s effort ahead of inherited effort and preserves the other shared options', async (_choice, reviewerEffort, expectedEffort) => {
      const sessionConfigOptionOverrides = { v: 1, updatedAt: 1, overrides: {
        reasoning_effort: { value: 'medium', updatedAt: 1 },
        verbosity: { value: 'concise', updatedAt: 1 },
      } };
      const reviewer = reviewerEffort ? { ...own, sessionConfigOptionOverrides: { v: 1, updatedAt: 2,
        overrides: { reasoning_effort: { value: reviewerEffort, updatedAt: 2 } } } } : own;
      const started = await startReview({ reviewers: [reviewer], sessionConfigOptionOverrides }, automatic, setup);
      expect(started.result, JSON.stringify(started.result)).toMatchObject({ ok: true });
      expect(started.runs).toHaveLength(1);
      expect(started.runs[0]).toMatchObject({ sessionConfigOptionOverrides: { overrides: {
        reasoning_effort: { value: expectedEffort }, verbosity: { value: 'concise' },
      } } });
    },
  );

  it('runs like the Session beside another Agent that keeps its own setup', async () => {
    const other = { kind: 'engine', engineId: OTHER };
    const started = await startReview({ reviewers: [own, other, own] }, byHand, setup);
    expect(reviewersOf(started)).toMatchObject([{ ...own, ...filled }, other, { ...own, ...filled }]);
    expect(reviewersOf(started)[1]).toEqual(other);
    expect(started.readReviewSessionSetup).toHaveBeenCalledTimes(1);
  });

  it('takes the setup its own admission read when the Session\'s Agent starts the Review', async () => {
    const started = await startReview({ reviewers: [own, own] }, { surface: 'agent',
      actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      externalActionTarget: byHand.externalActionTarget,
      agentStartContext: { caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine', directory: '/repo', appliedReasoningEffort: { optionId: 'reasoning_effort', value: 'high' },
          configuration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            permissionMode: 'default', modelSelection, connectedServices } },
        ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: 'default' } }, null);
    expect(reviewersOf(started)).toMatchObject([{ ...own, ...filled }, { ...own, ...filled }]);
    expect(started.readReviewSessionSetup).not.toHaveBeenCalled();
  });

  it('keeps the reviewer on the Agent\'s own model when that is what the Session runs on', async () => {
    const started = await startReview({ reviewers: [own, own] }, byHand, { agentTargetKey: OWN, roleIds: [], selection: {
      status: 'applied', backendTarget: OWN, modelId: null, connectedServices: null } });
    const native = { ...own, modelSelection: null, connectedServices: null };
    expect(reviewersOf(started)).toEqual([native, native]);
  });

  it.each([
    ['a model', { modelSelection: { ...modelSelection, providerConnectionId: 'own-provider' } }],
    ['the Agent default', { childSelection: 'agentDefault' }],
    ['an account', { connectedServices }],
  ])('keeps %s that the reviewer names itself', async (_name, named) => {
    const reviewer = { ...own, ...named };
    const started = await startReview({ reviewers: [reviewer, reviewer] }, byHand, setup);
    expect(reviewersOf(started)).toEqual([reviewer, reviewer]);
    expect(started.readReviewSessionSetup).not.toHaveBeenCalled();
  });

  it('runs a Role without an engine of its own like the Session, and leaves a Role with one alone', async () => {
    const follows = { ...own, roleId: 'follows' };
    const names = { ...own, roleId: 'names' };
    const started = await startReview({ reviewers: [follows, names] }, byHand, { ...setup, roleIds: ['follows'] });
    expect(reviewersOf(started)).toMatchObject([{ ...follows, ...filled }, names]);
    expect(reviewersOf(started)[1]).toEqual(names);
  });

  it.each([[undefined, undefined, filled], [modelSelection.modelId, undefined, filled], ['role-model', undefined, null],
    [modelSelection.modelId, modelSelection.providerConnectionId, filled], [modelSelection.modelId, 'role-provider', null]])(
    'asks the Roles its admission holds when the Session\'s Agent starts the Review (Role model: %s, Provider: %s)', async (modelId, providerConnectionId, taken) => {
      const reviewer = { ...own, roleId: 'builder' };
      const role: ResolvedRoleV1 = { roleId: 'builder', name: 'Builder', instructions: [], enabled: true,
        workspaceWrites: 'allow', secondOpinion: 'off', runsAs: { kind: 'background_run', intent: 'review' },
        ...(modelId ? { engine: { agentTargetKey: OWN, modelId, ...(providerConnectionId ? { providerConnectionId } : {}) } } : {}) };
      const started = await startReview({ reviewers: [reviewer, reviewer] }, { surface: 'agent',
        actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
        externalActionTarget: byHand.externalActionTarget,
        agentStartContext: { caller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
          baseline: { machineId: 'machine', directory: '/repo', appliedReasoningEffort: { optionId: 'reasoning_effort', value: 'high' },
            configuration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
              permissionMode: 'default', modelSelection, connectedServices } },
          ledSubtreeSessionIds: [], roles: { builder: role }, workDepthLimit: 4, callerPermissionCeiling: 'default' } }, null);
      if (taken) expect(reviewersOf(started)).toMatchObject([{ ...reviewer, ...taken }, { ...reviewer, ...taken }]);
      else expect(reviewersOf(started)).toEqual([reviewer, reviewer]);
    });

  it('stays unchanged when the host has no Session setup for this start', async () => {
    // Another Agent, another person's start or another person's Session.
    const started = await startReview({ reviewers: [own, own] }, byHand, null);
    expect(reviewersOf(started)).toEqual([own, own]);
  });

  it('keeps the first round\'s setup in a later round', async () => {
    const started = await startReview({ reviewers: [own, own] }, byHand, setup);
    started.readReviewSessionSetup.mockResolvedValue({ ...setup, selection: { ...setup.selection, modelId: 'later-model',
      modelSelection: { ...modelSelection, modelId: 'later-model' } } });
    const reviewId = started.rounds.mock.calls[0]?.[0].reviewId;
    if (!reviewId) throw new Error('Expected the Review record');
    const result = await started.runStep(1, { reviewId, roundOrdinal: 2 });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(started.runs[0]).toMatchObject(filled);
    expect(started.readReviewSessionSetup).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['cannot be read', { status: 'unavailable' as const }, 'execution_run_parent_selection_unavailable'],
    ['cannot run', { status: 'unavailable' as const, failureCause: { phase: 'session.start', errorClass: 'Error' as const,
      errorCode: 'provider_needs_authentication', httpStatus: null } }, 'execution_run_parent_selection_unavailable', /provider_needs_authentication.*reviewer/i],
    ['waits for its person to continue it', { status: 'unavailable' as const, failureCause: { phase: 'agent_runtime.daemon_result', errorClass: 'Error' as const,
      errorCode: 'lent_accounts_session_restart_required', httpStatus: null } }, 'execution_run_parent_selection_unavailable', /reviewer.*Stop this Session and send a message to continue it/],
    ['uses an account that cannot be passed on', { status: 'unavailable' as const, reason: 'direct_custody' as const },
      'execution_run_child_choice_required'],
  ])('starts nothing when the Session\'s setup %s', async (_name, selection, errorCode, words = /reviewer/i) => {
    const started = await startReview({ reviewers: [own, own] }, byHand, { agentTargetKey: OWN, roleIds: [], selection });
    expect(started.result).toMatchObject({ ok: false, errorCode, error: expect.stringMatching(words) });
    expect(started.rounds).not.toHaveBeenCalled();
  });
});
