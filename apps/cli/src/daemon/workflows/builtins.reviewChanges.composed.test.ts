import { engine, otherEngine, defaultWorkspace, workspace, builtin, accepted, harness, authoredEmptyReviewFixture } from './builtins.composed.testkit';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createScmBackendRegistry } from '@/scm/registry';
import { createGitBackend } from '../../../../../packages/plugins/scm-git/src/backend';
import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { describe, expect, it, vi } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { type WorkflowJsonValue } from './input';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each(['yolo', 'safe-yolo'] as const)('starts the shipped Review the changes Workflow as a person with %s rights', async (callerPermissionMode) => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
    const runId = '16800000-0000-4000-8000-000000000001';
    const start = await h.executeAction('workflow.run.start', {
      runId, source: { kind: 'catalog', workflow: 'builtin:review-and-converge' },
      inputs: { reviewSession: { serverId: 'home', sessionId: 'origin' },
        reviewers: [{ kind: 'engine', engineId: engine }], then: 'report' },
    }, { surface: 'ui', authority: 'present_user', callerPermissionMode,
      serverId: 'home', defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project: workspace },
    });
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const outcome = await h.runRetained(runId);
    expect(outcome, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded' });
    expect(h.store.list().find(row => row.blockId === 'review')).toMatchObject({ lifecycle: 'completed' });
    expect(h.launches.map(({ request }) => [request.intent, request.permissionMode])).toEqual([['review', 'read_only']]);
  });
  it.each([
    { intent: 'review', mode: 'yolo', expected: 'read_only' },
    { intent: 'review', mode: 'safe-yolo', expected: 'read_only' },
    { intent: 'plan', mode: 'yolo', expected: 'read_only', detached: true },
    { intent: 'plan', mode: 'safe-yolo', expected: 'read_only' },
    { intent: 'review', mode: 'yolo', stepMode: 'yolo', expected: 'permission_denied' },
    { intent: 'plan', mode: 'safe-yolo', requestMode: 'workspace_write', expected: 'permission_denied' },
    { intent: 'review', mode: 'yolo', requestMode: 'no_tools', expected: 'no_tools' },
    { intent: 'delegate', mode: 'yolo', expected: 'yolo' },
    { intent: 'delegate', mode: 'safe-yolo', expected: 'workspace_write' },
  ] as const)('admits a Workflow $intent with $mode as $expected ($detached)', async (testCase) => {
    const literal = (value: WorkflowJsonValue) => ({ kind: 'literal' as const, value });
    const { intent, mode, expected } = testCase;
    const detached = 'detached' in testCase;
    const nativeDetached = detached || intent === 'review';
    await withAdmittedSessionRun({ directOwner: true, machineRunOwner: nativeDetached, machineId: defaultWorkspace.machineId,
      prepareAccountRoleOverrides: true,
      ...(intent === 'review' ? { runtimePluginIds: ['happier.scm.backend.git'] } : {}),
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false }, read: () => undefined,
      }),
      run: async fixture => {
        const sessionId = nativeDetached ? null : fixture.session.sessionId;
        if (intent === 'review') {
          const file = join(fixture.directory, 'example.ts');
          runGit(fixture.directory, ['init', '-b', 'main']);
          await writeFile(file, 'export const value = 1;\n');
          runGit(fixture.directory, ['add', '--', 'example.ts']);
          runGit(fixture.directory, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
          await writeFile(file, 'export const value = 2;\n');
        }
        const target = { kind: 'agent' as const, identity: fixture.agentIdentity };
        const targetKey = buildBackendTargetKeyV2(target);
        const bridge = fixture.bridge!;
        const native = createExecutionRunRpcActionDeps({ manager: bridge,
          context: { sessionId, cwd: fixture.directory, machineId: defaultWorkspace.machineId, serverId: 'home',
            serverUrl: fixture.serverHttpBaseUrl, runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
            readPromptCredentials: async () => fixture.credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
        });
        const admit = vi.fn(native.executionRunStart);
        const accountId = fixture.requesterWorkAttributionV1.accountId;
        const h = harness({ accountId,
          projectDirectory: fixture.directory, requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
          additionalEngine: targetKey, admitNativeRun: admit,
          ...(intent === 'review' ? {
            scmComparison: async input => ScmComparisonCaptureOutputSchema.parse(await runWithScmAccountScope(accountId,
              () => executeScmActionOperation({ actionId: 'scm.diffSummary.capture', input, workingDirectory: fixture.directory,
                registry: createScmBackendRegistry([createGitBackend()]),
                authorizeSession: async id => id === undefined || id === fixture.session.sessionId }))),
          } : {}),
        });
        const actionId = intent === 'review' ? 'review.start'
          : intent === 'plan' ? 'subagents.plan.start' : 'subagents.delegate.start';
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [],
          defaults: { agentTarget: target, permissionMode: mode },
          blocks: [{ kind: 'action', id: 'check', actionId,
            ...('stepMode' in testCase ? { execution: { permissionMode: testCase.stepMode } } : {}),
            input: {
              instructions: literal('Check the workspace'),
              ...(nativeDetached ? { target: literal({ kind: 'detached' }) } : { sessionId: literal(fixture.session.sessionId) }),
              ...(intent === 'review' ? { reviewers: literal([{ kind: 'engine', engineId: targetKey }]) }
                : { backendTargetKeys: literal([targetKey]) }),
              ...('requestMode' in testCase ? { permissionMode: literal(testCase.requestMode) } : {}),
            },
          }],
        });
        const runId = '16800000-0000-4000-8000-000000000002';
        const start = await h.executeAction('workflow.run.start', { runId, source: { kind: 'inline', definition } }, {
          surface: 'ui', authority: 'present_user', callerPermissionMode: mode, serverId: 'home',
          defaultSessionId: fixture.session.sessionId, defaultSessionMachineId: defaultWorkspace.machineId,
          externalActionTarget: { kind: 'machine', machineId: defaultWorkspace.machineId,
            project: { machineId: defaultWorkspace.machineId, directory: fixture.directory } },
        });
        expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
        const outcome = await h.runRetained(runId);
        const attempts = h.store.list().filter(row => row.blockId === 'check');
        expect(admit, JSON.stringify(attempts)).toHaveBeenCalledOnce();
        expect(admit.mock.calls[0]?.[0]).toBe(sessionId);
        const admitted = await admit.mock.results[0]?.value;
        if (expected === 'permission_denied') {
          expect(admitted).toMatchObject({ ok: false, errorCode: 'permission_denied' });
          expect(attempts[0]).toMatchObject({ lifecycle: 'failed', reason: 'permission_denied' });
        } else {
          expect(admitted, JSON.stringify({ admitted, attempts })).toMatchObject({ runId: expect.any(String) });
          const nativeId = admitted && typeof admitted === 'object' && 'runId' in admitted ? String(admitted.runId) : '';
          expect(bridge.get(nativeId)).toMatchObject({ intent, permissionMode: expected });
          expect(outcome, JSON.stringify(attempts)).toMatchObject({ state: 'succeeded' });
        }
      },
    });
  });
  it('executes a newly authored review once without an automatic fix or model completion check', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
    const run = await h.run(builtin('review-and-converge'), { reviewers: [{ kind: 'engine', engineId: engine }] });
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded', finalOutput: { review: expect.anything() } });
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(1);
    expect(h.events).not.toContain('check');
    expect(h.events).not.toContain('verify');
    expect(h.commentReads).toEqual([]);
  });
  it('finishes Review changes quietly when the comparison is empty', async () => {
    const snapshot = await accepted(builtin('review-and-converge'), {
      reviewers: [{ kind: 'engine', engineId: engine }], then: 'fix',
    });
    const h = harness({ emptyReviewComparison: true });

    const run = await h.runAccepted(snapshot);
    expect(run).toMatchObject({ state: 'skipped', skippedReason: 'no_work' });
    expect(run).not.toHaveProperty('finalOutput');
    expect(run).not.toHaveProperty('finalResult');
    const review = h.store.list().find(row => row.blockId === 'review');
    expect(review).toMatchObject({ lifecycle: 'skipped', reason: 'no_changes_in_scope' });
    expect(review).not.toHaveProperty('result');
    expect(review?.execution?.kind === 'action' ? review.execution.output : undefined).toBeUndefined();
    expect(h.store.list().find(row => row.blockId === 'review-composition'))
      .toMatchObject({ lifecycle: 'skipped', reason: 'no_work' });

    await expect(h.runAccepted(snapshot)).resolves.toEqual(run);
    expect(h.launches).toEqual([]);
    expect(h.readReviewTransportCounts().creates).toBe(0);
  });

  it.each(['step', 'run', 'successor'] as const)('honors authored %s failure handling after an empty Review', async (owner) => {
    const { h, review, step, inputs, defaults, evidence } = authoredEmptyReviewFixture();
    const handler = step('handle-empty');
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs, defaults,
      blocks: [
        owner === 'step' ? { ...review, onFailure: { then: 'continue', steps: [handler] } } : review,
        ...(owner === 'successor' ? [{ ...handler, runWhen: 'failure' }] : []),
        step('run-tests'),
      ],
      ...(owner === 'run' ? { onRunFailure: [handler] } : {}),
    });

    const run = await h.runAccepted(await accepted(definition, evidence));
    expect(h.store.list().find(row => row.blockId === 'review'))
      .toMatchObject({ lifecycle: 'failed', reason: 'no_changes_in_scope' });
    expect(h.store.list().find(row => row.blockId === handler.id)).toMatchObject({ lifecycle: 'completed' });
    if (owner !== 'run') {
      expect(run).toMatchObject({ state: 'succeeded', completedWithFailures: true });
      expect(h.store.list().find(row => row.blockId === 'run-tests')).toMatchObject({ lifecycle: 'completed' });
    } else {
      expect(run).toMatchObject({ state: 'failed', reason: 'no_changes_in_scope' });
      expect(h.store.list().some(row => row.blockId === 'run-tests')).toBe(false);
    }
  });

  it('explains why an unhandled empty Review ends a sequence with unrun successors', async () => {
    const { h, review, step, inputs, defaults, evidence } = authoredEmptyReviewFixture();
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs, defaults, blocks: [step('setup'), review, step('run-tests')],
    });
    const snapshot = await accepted(definition, evidence);

    const run = await h.runAccepted(snapshot);
    expect(run).toMatchObject({
      state: 'skipped', skippedReason: 'no_work', skippedSummary: 'There are no changes to review.',
    });
    expect(h.store.list().find(row => row.blockId === 'setup')).toMatchObject({ lifecycle: 'completed' });
    expect(h.store.list().find(row => row.blockId === 'review')).toMatchObject({
      lifecycle: 'skipped', reason: 'no_changes_in_scope',
    });
    expect(h.store.list().some(row => row.blockId === 'run-tests')).toBe(false);
    await expect(h.runAccepted(snapshot)).resolves.toEqual(run);
  });

  it.each(['parallel', 'loop'] as const)('keeps processing the other %s member after an empty Review', async (kind) => {
    const { h, review, step, inputs, defaults, evidence } = authoredEmptyReviewFixture();
    const otherMember = step('run-tests');
    const collection = kind === 'parallel'
      ? { kind, id: 'projects', failurePolicy: 'collect_outcomes', maxConcurrent: 1, branches: [
        { id: 'clean', blocks: [review] }, { id: 'other', blocks: [otherMember] },
      ] }
      : { kind, id: 'projects', repetition: { kind: 'items', execution: 'parallel', maxConcurrent: 1,
        failurePolicy: 'collect_outcomes', items: { kind: 'literal', value: ['clean', 'other'] } }, body: [{
        kind: 'if', id: 'project-work', when: { kind: 'compare', operator: 'eq',
          left: { kind: 'item', field: 'value' }, right: { kind: 'literal', value: 'clean' } },
        then: [review], otherwise: [otherMember],
      }] };
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs, defaults, blocks: [collection] });

    const run = await h.runAccepted(await accepted(definition, evidence));
    expect(h.store.list().find(row => row.blockId === 'review'))
      .toMatchObject({ lifecycle: 'failed', reason: 'no_changes_in_scope' });
    expect(h.store.list().find(row => row.blockId === otherMember.id)).toMatchObject({ lifecycle: 'completed' });
    expect(run).toMatchObject({ state: 'succeeded', completedWithFailures: true });
  });

  it('interrupts Review & converge with the reviewer refusal when every leg was denied', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, reviewerFailureCode: 'resource_forbidden' });
    const reviewers = [{ kind: 'engine', engineId: engine }];
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers, then: 'fix',
      steps: [{ kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers, instructions: 'Verify persisted findings' }] });

    const run = await h.runAccepted(snapshot);
    const launchedReviewers = h.launches.filter(({ request }) => request.intent === 'review');
    expect(launchedReviewers).toHaveLength(2);
    const reviewRound = ReviewRoundBindingV1Schema.parse(
      (launchedReviewers[0]?.request.intentInput as { reviewRound?: unknown }).reviewRound);
    expect(h.readReviewMetadata(reviewRound.reviewId)?.state).toBe('failed');
    expect((await h.readReview(reviewRound.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject([
      { reason: { errorCode: 'resource_forbidden' } }, { reason: { errorCode: 'resource_forbidden' } },
    ]);
    await expect(h.executeAction('review.get', { reviewId: reviewRound.reviewId }, { surface: 'ui', serverId: 'home' }))
      .resolves.toMatchObject({ ok: true, result: { review: { state: 'failed', counts: { total: 0 } } } });
    expect(run).toMatchObject({ state: 'interrupted', reason: 'resource_forbidden' });
    expect(h.store.list().find(row => row.blockId === 'settle')).toMatchObject({ lifecycle: 'failed', reason: 'resource_forbidden' });
    expect(h.store.list().some(row => row.blockId === 'fix')).toBe(false);
  });
  it.each([
    { code: 'agent_isolation_unavailable', fixtures: { reviewerStartRefusal: 'agent_isolation_unavailable' } },
    { code: 'ACP_CATALOG_UNAVAILABLE', fixtures: { reviewCatalogRefusal: true } },
  ] as const)('settles a Review Workflow when every reviewer start is refused with $code', async ({ code, fixtures }) => {
    const h = harness({ ...fixtures, reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewers = [{ kind: 'engine', engineId: engine }];
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers, then: 'fix',
      steps: [{ kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers, instructions: 'Verify persisted findings' }] });

    const run = await h.runAccepted(snapshot);
    const prepared = h.store.list().find(row => row.blockId === 'prepare')?.result as { reviewRound?: unknown } | undefined;
    const reviewRound = ReviewRoundBindingV1Schema.parse(prepared?.reviewRound);
    expect((await h.readReview(reviewRound.reviewId))?.rounds[0]).toMatchObject({ state: 'failed', reviewerOutcomes: [
      { reason: { run: 'launch_failed', errorCode: code } }, { reason: { run: 'launch_failed', errorCode: code } },
    ] });
    expect(run).toMatchObject({ state: 'interrupted', reason: code });
    expect(h.readReviewMetadata(reviewRound.reviewId)?.state).toBe('failed');
    expect(h.store.list().some(row => row.blockId === 'fix')).toBe(false);
  });
  it('retains the withheld Settings refusal through two detached Review leaves and settlement', async () => {
    const code = 'requester_account_material_unavailable';
    const failureCause = { phase: 'requester.settings', errorClass: 'Error', errorCode: code,
      httpStatus: null, nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } as const;
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, detachedReviewerStartFailure: {
      ok: false, errorCode: code, error: code, effectAttempted: false, failureCause,
      details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
    } });
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers: [
      { kind: 'engine', engineId: engine }, { kind: 'engine', engineId: otherEngine },
    ] });

    const run = await h.runAccepted(snapshot);
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'interrupted', reason: code });
    expect(h.store.list().find(row => row.blockId === 'settle')).toMatchObject({ lifecycle: 'failed',
      reason: code, failureCause });
    const prepared = h.store.list().find(row => row.blockId === 'prepare')?.result as { reviewRound?: unknown } | undefined;
    const round = ReviewRoundBindingV1Schema.parse(prepared?.reviewRound);
    const saved = await h.readReview(round.reviewId);
    expect(saved?.rounds[0]).toMatchObject({ state: 'failed', reviewerOutcomes: [
      { reason: { run: 'launch_failed', errorCode: code, failureCause } },
      { reason: { run: 'launch_failed', errorCode: code, failureCause } },
    ] });
  });
});
