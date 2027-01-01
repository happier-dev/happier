import { agentTarget, engine, otherEngine, workspace, builtin, historicalReview, engineReviewers, accepted, harness } from './builtins.composed.testkit';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, type ActionExecutorDeps, type ActionExecuteResult, ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { type WorkflowDefinitionV1, WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { type WorkflowActionExecutor } from './coordinator';
import { type WorkflowJsonValue } from './input';
import { prepareWorkflowAcceptedWorkspaceTarget } from './resolveWorkflowWorkspace';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import * as reviewComposition from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { admitAgentStartV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { readWorkflowRunLeafStartRequestV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it('admits a Session-bound Review Workflow on its resolved workspace without starting a reviewer', async () => {
    const h = harness({ prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
      // Substitute filesystem and SCM inspection only; retain workspace admission.
      pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: workspace.directory } }),
    }) });
    const result = await h.executeAction('review.start', {
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', instructions: 'Review this repository read-only.',
      reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'origin' } }],
    }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
      admission: 'created', run: { machineId: workspace.machineId, state: 'running' },
      reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 },
    } });
    expect(h.launches).toEqual([]);
  });

  it('retains the declared Review storage failure without replaying an uncertain Hunt write', async () => {
    const failure: ActionExecuteFailure = { ok: false, errorCode: 'action_failed', error: 'action_failed',
      details: { reasonCode: 'review_record_write_unavailable' }, failureCause: {
        phase: 'artifact.create', errorClass: 'HttpStatusError', errorCode: 'database_unavailable', httpStatus: 503,
      } };
    const h = harness({ reviewCreateFailure: failure });
    const snapshot = await accepted(builtin('repository-review'), { cwd: '/repo', instructions: 'Find repository issues.',
      reviewers: [{ kind: 'engine', engineId: engine }],
    }, false);
    expect(await h.runAccepted(snapshot, false, 'uncertain-hunt')).toMatchObject({ state: 'outcome_uncertain' });
    const retained = h.store.list().find(row => row.blockId === 'review');
    expect(retained).toMatchObject({ lifecycle: 'outcome_uncertain', result: failure.details, failureCause: failure.failureCause });
    expect(h.launches).toEqual([]);
    expect(await h.runAccepted(snapshot, false, 'uncertain-hunt')).toMatchObject({ state: 'outcome_uncertain' });
    expect(h.store.list().find(row => row.blockId === 'review')).toEqual(retained);
  });
  it.each([false, true])('retains saved Hunt lineage through real Review execution (composed: %s)', async composed => {
    const reviewIds: string[] = [];
    for (const runId of ['hunt-first-attempt', 'hunt-retry']) {
      const h = harness({ reviewCounts: { total: 0, needsDecision: 0 },
        reviewerUsage: { inputTokens: 100, outputTokens: 20, costUsd: 0.5 } });
      const snapshot = await accepted(builtin('repository-review'), { cwd: '/repo', instructions: 'Find repository issues.',
        reviewers: [{ kind: 'engine', engineId: engine }, ...(composed ? [{ kind: 'engine', engineId: otherEngine }] : [])],
      }, false, false, { source: { kind: 'saved', definitionId: 'saved-hunt',
        revision: { headerVersion: 2, bodyVersion: 2 }, savedBy: null } });
      const outcome = await h.runAccepted(snapshot, false, runId);
      expect(outcome).toMatchObject({ state: 'succeeded' });
      const reviews = h.launches.filter(launch => launch.request.intent === 'review');
      expect(reviews).toHaveLength(composed ? 2 : 1);
      expect(h.readRunUsage(runId)).toEqual(composed ? { inputTokens: 200, outputTokens: 40, costUsd: 1 }
        : { inputTokens: 100, outputTokens: 20, costUsd: 0.5 });
      for (const launch of reviews) {
        const intentInput = launch.request.intentInput as Readonly<Record<string, unknown>>;
        const round = ReviewRoundBindingV1Schema.parse(intentInput.reviewRound);
        expect(h.readReviewMetadata(round.reviewId)).toMatchObject({ workflowId: 'saved-hunt', sourceKind: 'workflow' });
        if (!reviewIds.includes(round.reviewId)) reviewIds.push(round.reviewId);
      }
    }
    expect(reviewIds).toHaveLength(2);
  });
  // REVIEWS-1117 plan 03 U2: new authored starts are one pass. Accepted
  // historical definitions retain their original loop, rather than supplying
  // that loop as the current starter's execution policy.
  it('admits each intentional Review engine once and dispatches its frozen Role after the catalog changes', async () => {
    const h = harness({ workDepthLimit: 1, reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewInput = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once.', reviewers: [
      { kind: 'engine', engineId: engine, roleId: 'custom-reviewer', connectedServices: null },
      { kind: 'engine', engineId: engine, roleId: 'custom-reviewer', connectedServices: null },
    ] });
    let source = RoleArtifactV1Schema.parse({ name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review as selected.'), enabled: true,
      workspaceWrites: 'allow', secondOpinion: 'off',
      engine: { agentTargetKey: otherEngine, modelId: 'admitted-model' }, runsAs: { kind: 'background_run', intent: 'review' } });
    const roleReads: string[] = [];
    const admitted: string[] = [];
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const snapshot = await accepted(composed.definition, composed.inputs, true, false, {
      admission: { kind: 'agent', admitLeaf: async (leaf, facts) => {
        admitted.push(leaf.blockId);
        return admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, readWorkflowRunLeafStartRequestV1(leaf), {
          caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          callerPermissionCeiling: 'read-only', workDepthLimit: 1,
        });
      } },
      effects: { readRoleSelection: async roleId => {
        if (roleId === undefined) return {};
        roleReads.push(roleId);
        return { settingsRoles: { [roleId]: source } };
      } },
    });
    expect(admitted).toEqual(['step-1-reviewer-1', 'step-1-reviewer-2']);
    expect(roleReads).toEqual(['custom-reviewer']);
    expect(snapshot.materializedLeaves.filter(leaf => leaf.role).map(leaf => ({
      roleId: leaf.role?.roleId, target: leaf.selection.agentTarget, model: leaf.selection.modelSelection?.ref.modelId,
    }))).toEqual(Array.from({ length: 2 }, () => ({ roleId: 'custom-reviewer',
      target: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, model: 'admitted-model' })));
    source = RoleArtifactV1Schema.parse({ ...source, enabled: false,
      engine: { agentTargetKey: engine, modelId: 'changed-model' } });
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(roleReads).toEqual(['custom-reviewer']);
    expect(h.store.list().filter(row => row.lifecycle === 'failed').map(row => ({ blockId: row.blockId, reason: row.reason }))).toEqual([]);
    expect(h.launches.map(({ request }) => ({ intent: request.intent, modelId: request.modelId,
      backendTarget: request.backendTarget, connectedServices: request.connectedServices }))).toEqual([
      { intent: 'review', modelId: 'admitted-model', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, connectedServices: null },
      { intent: 'review', modelId: 'admitted-model', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, connectedServices: null },
    ]);
    expect(admitted).toHaveLength(2);
  });

  it('dispatches each loop Run with its frozen Role', async () => {
    const h = harness();
    const names = ['builder', 'reviewer'];
    const reference = { kind: 'happier.workflowInput' as const, ref: 'workflowInput:0', label: 'Item' };
    const token = formatInlineReferenceTokenV1(reference);
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
      roles: names.map(name => ({ roleId: `team_${name}`, name, instructions: roleInstructionsFromTextV1(`Instructions for ${name}`),
        engine: { agentTargetKey: engine }, runsAs: { kind: 'background_run', intent: 'delegate' } })),
      blocks: [{ kind: 'loop', id: 'loop',
        repetition: { kind: 'items', items: literal(names), execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [{ kind: 'action', id: 'start', actionId: 'execution.run.start', input: {
          sessionId: literal(null), intent: literal('delegate'), instructions: literal('Work.'),
          backendTarget: literal(agentTarget), permissionMode: literal('read_only'), retentionPolicy: literal('resumable'),
          runClass: literal('bounded'), ioMode: literal('request_response'),
          roleId: { kind: 'text', input: [{ kind: 'item', field: 'value' }],
            document: { text: `team_${token}`, references: [{ ...reference, token }] } },
        } }],
      }],
    });
    const snapshot = await accepted(definition);
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(h.launches.map(({ request, options }) => {
      const roleId = String(request.roleId);
      return { roleId, instructions: options?.agentStartContext?.roles[roleId]?.instructions };
    })).toEqual(names.map(name => ({ roleId: `team_${name}`, instructions: roleInstructionsFromTextV1(`Instructions for ${name}`) })));
  });

  it('starts the approved Agent with its Run Role and limits after the observer publishes Running', async () => {
    const artifactId = 'agent-start-approval';
    const runId = '00000000-0000-4000-8000-000000000a32';
    const actionId = 'execution.run.start';
    const observer = Promise.withResolvers<Parameters<NonNullable<WorkflowActionExecutor['observeApproval']>>[0]>();
    const settlement = Promise.withResolvers<ActionExecuteResult>();
    let approval: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
    const readApproval = () => approval;
    const h = harness({
      workDepthLimit: 2,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [actionId]: { approvalRequiredSurfaces: ['agent'] },
      } }),
      approvalsCreate: async ({ request }) => { approval = request; return { artifactId }; },
      approvalsGet: async () => readApproval(),
      approvalsUpdate: async ({ request }) => {
        approval = request;
        if (request.status === 'approved' || request.status === 'executing') {
          const { onApproved } = await observer.promise;
          await onApproved?.();
        }
        return { ok: true };
      },
      observeApproval: async input => {
        observer.resolve(input);
        return settlement.promise;
      },
    });
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const instructions = roleInstructionsFromTextV1('Work within the approved Run.');
    const callerLimits = { workspaceWrites: 'deny' as const, onlyTools: ['Read'] };
    const snapshot = await accepted({
      version: 1, defaults: {}, inputs: [],
      roles: [{ roleId: 'runner', name: 'Runner', instructions, engine: { agentTargetKey: engine },
        runsAs: { kind: 'background_run', intent: 'delegate' } }],
      blocks: [{ kind: 'action', id: 'start', actionId, input: {
        sessionId: literal(null), intent: literal('delegate'), instructions: literal('Work.'), roleId: literal('runner'),
        backendTarget: literal(agentTarget), permissionMode: literal('read_only'), retentionPolicy: literal('resumable'),
        runClass: literal('bounded'), ioMode: literal('request_response'),
      } }],
    }, {}, false, false, {
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only', callerLimits },
      authenticatedStarterV1: { requestRef: 'start-agent-workflow', requester: { serverId: 'home', accountId: 'account' } },
    });
    const pending = h.runAccepted(snapshot, false, runId);
    try {
      await vi.waitFor(() => {
        const row = h.store.list().find(row => row.blockId === 'start');
        expect(row, JSON.stringify(row)).toMatchObject({ lifecycle: 'waiting_for_approval', execution: { output: { artifactId } } });
      });
      expect(h.launches).toEqual([]);

      const decision = await h.executeAction('approval.request.decide', { artifactId, decision: 'approve' },
        { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
          runtimeActionMachineId: workspace.machineId });
      expect(h.store.list().find(row => row.blockId === 'start')).toMatchObject({
        lifecycle: 'running', execution: { output: { artifactId } },
      });
      expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
      expect(h.launches).toMatchObject([{
        request: { roleId: 'runner' },
        options: { agentStartContext: { caller: { runId, runDepth: snapshot.workDepth }, callerPermissionCeiling: 'read-only',
          callerLimits, roles: { runner: { instructions } }, workDepthLimit: 2 } },
      }]);
      const executed = readApproval();
      const effect = executed && buildActionExecuteResultFromRecordedApprovalExecution(executed);
      if (!effect) throw new Error('Expected the settled Action execution');
      settlement.resolve(effect);
      expect(await pending).toMatchObject({ state: 'succeeded' });
    } finally {
      settlement.resolve({ ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' });
      await pending;
    }
  });

  // An Action can name its Role inside its own input rather than on the step. Admission freezes that
  // definition too, so the start carries what the person accepted after the catalog changes.
  it.each([
    { startedBy: 'user', actionId: 'review.start' },
    { startedBy: 'agent', actionId: 'review.start' },
    { startedBy: 'trigger', actionId: 'review.start' },
    { startedBy: 'user', actionId: 'execution.run.start' },
    { startedBy: 'user', actionId: 'subagents.delegate.start' },
  ] as const)('dispatches the frozen Role an Action names in its input ($actionId, started by $startedBy)', async ({ startedBy, actionId }) => {
    const h = harness({ workDepthLimit: 1, reviewCounts: { total: 0, needsDecision: 0 } });
    let source = RoleArtifactV1Schema.parse({ name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review as selected.'), enabled: true,
      workspaceWrites: 'deny', secondOpinion: 'off', engine: { agentTargetKey: otherEngine, modelId: 'role-model' },
      runsAs: { kind: 'background_run', intent: actionId === 'review.start' ? 'review' : 'delegate' } });
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const target = { kind: 'detached' };
    const definition: WorkflowDefinitionV1 = { version: 1, defaults: {},
      inputs: actionId === 'review.start' ? [{ name: 'reviewers', valueType: 'json', required: true }] : [],
      blocks: [{ kind: 'action', id: 'named-role', actionId, input: actionId === 'review.start'
        ? { target: literal(target), scope: literal('repository'), instructions: literal('Review once.'), reviewers: { kind: 'input', name: 'reviewers' } }
        : actionId === 'execution.run.start'
          ? { sessionId: literal(null), intent: literal('delegate'), instructions: literal('Work.'), roleId: literal('custom-reviewer'),
            backendTarget: literal({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }),
            permissionMode: literal('read_only'), retentionPolicy: literal('resumable'), runClass: literal('bounded'), ioMode: literal('request_response') }
          : { target: literal(target), instructions: literal('Work.'), backendTargetKeys: literal([engine]), roleId: literal('custom-reviewer') } }] };
    const roleReads: string[] = [];
    const acceptance = accepted(definition, actionId === 'review.start'
      ? { reviewers: [{ kind: 'engine', engineId: engine, roleId: 'custom-reviewer', connectedServices: null }] } : {}, true, false, {
      ...(startedBy !== 'user' ? { admission: { ...(startedBy === 'trigger' ? { kind: 'trigger' as const, workDepth: 1 } : { kind: 'agent' as const }),
        admitLeaf: async (leaf, facts) =>
        admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, readWorkflowRunLeafStartRequestV1(leaf), {
          caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          callerPermissionCeiling: 'default', workDepthLimit: 1,
        }) } } : {}),
      effects: { readRoleSelection: async roleId => {
        if (roleId === undefined) return {};
        roleReads.push(roleId);
        return { settingsRoles: { [roleId]: source } };
      } },
    });
    await expect(acceptance).resolves.toBeDefined();
    const snapshot = await acceptance;
    source = RoleArtifactV1Schema.parse({ ...source, enabled: false });
    const outcome = await h.runAccepted(snapshot);
    const evidence = JSON.stringify({ outcome, failed: h.store.list().filter(row => row.lifecycle === 'failed').map(row => row.reason) });
    expect(h.launches, evidence).toHaveLength(1);
    expect(h.launches[0]?.options?.agentStartContext?.roles['custom-reviewer'], evidence).toMatchObject({
      roleId: 'custom-reviewer', enabled: true, instructions: roleInstructionsFromTextV1('Review as selected.'), workspaceWrites: 'deny' });
    // The Role's own engine never replaces the one the Action names.
    expect(h.launches[0]?.request, evidence).toMatchObject({ roleId: 'custom-reviewer' });
    expect(JSON.stringify(h.launches[0]?.request.backendTarget), evidence).toContain('codex');
    expect(roleReads).toEqual(['custom-reviewer']);
  });

  it.each([
    // A Role the requester cannot see is absent from a complete listing, exactly like a deleted one.
    { listing: 'ready', code: 'role_target_unavailable' },
    { listing: 'partial', code: 'role_source_incomplete' },
  ] as const)('refuses a reviewer Role missing from a $listing listing at acceptance and names it', async ({ listing, code }) => {
    await expect(accepted({ version: 1, defaults: {}, inputs: [], blocks: [{ kind: 'action', id: 'named-role', actionId: 'review.start', input: {
      target: { kind: 'literal', value: { kind: 'detached' } }, scope: { kind: 'literal', value: 'repository' },
      instructions: { kind: 'literal', value: 'Review once.' },
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: engine, roleId: 'hidden-reviewer', connectedServices: null }] } } }] }, {}, true, false, {
      effects: { readRoleSelection: async () => ({ roleSourceInventory: { status: listing, entries: [] } }) },
    })).rejects.toThrow(JSON.stringify({ code, roleId: 'hidden-reviewer', blockId: 'named-role' }));
  });

  it('refuses a forbidden Review engine at acceptance before native effects', async () => {
    const h = harness();
    const reviewInput = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once.',
      reviewers: [{ kind: 'engine', engineId: engine }] });
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, await h.admitReview(reviewInput));
    await expect(accepted(composed.definition, composed.inputs, true, false, {
      admission: { kind: 'agent', admitLeaf: async leaf => admitAgentStartV1({ ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        allowBackendTargetOverride: false }, readWorkflowRunLeafStartRequestV1(leaf), {
        caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
        ledSubtreeSessionIds: [], roles: {}, callerPermissionCeiling: 'read-only', workDepthLimit: 1,
      }) },
    })).rejects.toThrow('policy_denied_field');
    expect(h.launches).toEqual([]);
  });

  it.each(['owner', 'guest'] as const)('admits an authored outside Workflow repeat of the exact Review it created (%s)', async (requester) => {
    const parentRunId = '00000000-0000-4000-8000-000000000a12';
    const reviewers = [engine, otherEngine].map(engineId => ({ kind: 'engine', engineId }));
    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
      'review.start': ['agent'], 'review.new_round': ['agent'], 'workflow.run.start': ['agent'],
    } });
    let reviewRound: ReturnType<typeof ReviewRoundBindingV1Schema.parse> | undefined;
    let originalRunId: string | undefined;
    const unexpectedApprovals: string[] = [];
    const h: ReturnType<typeof harness> = harness({ actionsSettings: settings, reviewCounts: { total: 0, needsDecision: 0 },
      ...(requester === 'guest' ? { machineAdmission: {
        actorAccountId: 'account', custodianAccountId: 'machine-owner', machineId: workspace.machineId,
        installationId: '00000000-0000-4000-8000-000000000a13', role: 'manage', encryptionMode: 'plain',
      } } : {}),
      approvalsCreate: async ({ request }) => {
        unexpectedApprovals.push(request.actionId);
        throw new Error('Unexpected approval in the authored Review journey');
      },
      session: async () => {
        // The native Session returns an exact Run link from the Review the coordinator just finished.
        const launches = h.launches.filter(({ request }) => request.intent === 'review');
        expect(launches).toHaveLength(2);
        const binding = ReviewRoundBindingV1Schema.parse(
          (launches[0]?.request.intentInput as { reviewRound?: unknown }).reviewRound);
        expect(launches[1]?.request.intentInput).toMatchObject({ reviewRound: binding });
        reviewRound = binding;
        expect(h.readReviewMetadata(binding.reviewId)).toMatchObject({ workflowRunId: parentRunId });
        const record = await h.readReview(binding.reviewId);
        const round = record?.rounds.find(candidate => candidate.ordinal === binding.roundOrdinal);
        const roundRun = round?.runs.find(run => run.kind === 'workflow');
        if (!roundRun) throw new Error('Review did not record its round Workflow');
        originalRunId = roundRun.runId;
        return { runId: roundRun.runId };
      },
    });
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
      defaults: { agentTarget, approvalProfileId: null, permissionMode: 'read-only', conversation: { kind: 'origin_session' } },
      blocks: [
        { kind: 'action', id: 'initial-review', actionId: 'review.start', input: {
          target: { kind: 'literal', value: { kind: 'detached' } },
          cwd: { kind: 'literal', value: workspace.directory },
          scope: { kind: 'literal', value: 'repository' },
          instructions: { kind: 'literal', value: 'Review the repository' },
          reviewers: { kind: 'literal', value: reviewers },
        } },
        { kind: 'step', id: 'choose-repeat', document: { text: 'Select the completed Review Run.', references: [], attachments: [] },
          input: [{ kind: 'result', producer: { blockId: 'initial-review', scope: { kind: 'current' } }, path: [] }],
          result: { kind: 'json', schema: { type: 'object', properties: { runId: { type: 'string' } },
            required: ['runId'], additionalProperties: false } } },
        { kind: 'action', id: 'repeat-review', actionId: 'review.new_round', input: {
          runId: { kind: 'result', producer: { blockId: 'choose-repeat', scope: { kind: 'current' } }, path: ['runId'] },
        } },
      ],
    });
    const parent = await accepted(definition);
    const outcome = await h.runAccepted({ ...parent, origin: { kind: 'direct',
      ...parent.origin, actionPolicy: { authority: 'account_automation',
        approvalProfileId: null, approvalProfileSource: 'workflow' } } }, true, parentRunId);
    const steps = h.store.list().filter(row => row.runId === parentRunId);
    const diagnostic = JSON.stringify({ state: outcome.state, reason: outcome.reason, unexpectedApprovals,
      steps: steps.map(({ blockId, lifecycle, reason, failureCause }) => ({ blockId, lifecycle, reason, failureCause })) });
    expect(h.launches.filter(({ request }) => request.intent === 'review').length, diagnostic).toBeGreaterThanOrEqual(2);
    expect(reviewRound, diagnostic).toBeDefined();
    const repeated = steps.find(row => row.blockId === 'repeat-review');
    expect(repeated, diagnostic).toMatchObject({ lifecycle: 'completed', result: {
      admission: 'created', run: { id: expect.any(String), ownerAccountId: 'account' },
    } });
    expect(repeated?.result).not.toMatchObject({ run: { id: originalRunId } });
    expect(outcome, diagnostic).toMatchObject({ state: 'succeeded' });
  });

  it('admits an unresolved Review roster at invocation through the ordinary depth policy', async () => {
    const h = harness({ workDepthLimit: 1, session: () => [{ kind: 'engine', engineId: engine }] });
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
      defaults: { agentTarget, permissionMode: 'read-only', conversation: { kind: 'origin_session' } },
      blocks: [
        { kind: 'step', id: 'choose', document: { text: 'Choose reviewers', references: [], attachments: [] },
          result: { kind: 'json', schema: { type: 'array', items: { type: 'object' } } } },
        { kind: 'action', id: 'review', actionId: 'review.start', input: {
          scope: { kind: 'literal', value: 'repository' }, instructions: { kind: 'literal', value: 'Review once.' },
          reviewers: { kind: 'result', producer: { blockId: 'choose', scope: { kind: 'current' } }, path: [] },
        } },
      ],
    });
    const snapshot = await accepted(definition, {}, true, false, {
      admission: { kind: 'agent', admitLeaf: async leaf => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        readWorkflowRunLeafStartRequestV1(leaf), {
          caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: {}, callerPermissionCeiling: 'read-only', workDepthLimit: 1,
        }) },
    });
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'failed', reason: 'work_depth_exceeded' });
    expect(h.launches).toEqual([]);
  });

  it('executes a frozen multipass Review panel after the starter changes', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }, { verdict: 'converged' }], session: (id) => {
      expect(id).toBe('verify'); return 'verified';
    } });
    // Keep the earlier panel topology with the current Review Action operand.
    const snapshot = await accepted(historicalReview(), { reviewers: engineReviewers([engine]) });
    await expect(h.runAccepted(snapshot)).resolves.toMatchObject({ state: 'succeeded',
      finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.events).toEqual(['review', 'check', 'verify', 'review', 'check']);
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(2);
    expect(h.sessionTargets).toEqual(['origin']);
  });
});
