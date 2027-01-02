import { agentTarget, workspace, credentials, harness } from './builtins.composed.testkit';
import { WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1, WORKFLOW_RUN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { projectReviewBeforeAfterV1 } from '@happier-dev/protocol/reviews/reviewBeforeAfterV1';
import { projectReviewTryItExpectationsV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { WorkflowReviewCaptureResultV1Schema } from '@happier-dev/protocol/workflows/workflowDiscussionCaptureV1';
import { captureReviewComparisonWorkflowV1, selectReviewComparisonScenariosV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { describe, expect, it, vi } from 'vitest';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { authorizedDispatch, testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, parseExternalActionDaemonDispatchResultV1 } from '@happier-dev/protocol/actions';
import tweetnacl from 'tweetnacl';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, type ActionExecutorContext, type JsonValue, ActionsSettingsV1Schema, ReviewCommentV1Schema } from '@happier-dev/protocol';
import type { RpcHandler } from '@/api/rpc/types';
import type { ReviewVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import * as reviewComposition from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each(['admitted assignment', 'authored Workflow'] as const)('checks a Try it Session against the %s', async (assignment) => {
    const writes: unknown[] = [];
    const inputs: Array<{ sessionId: string; text: string; scope: ReviewVerificationScopeV1 | undefined }> = [];
    let sessionNumber = 0;
    let repaired = false;
    let viewerOfRun: string | undefined;
    const machineAdmission = {
      actorAccountId: 'account', custodianAccountId: 'machine-owner', machineId: workspace.machineId,
      installationId: '00000000-0000-4000-8000-000000000a13', role: 'manage', encryptionMode: 'plain',
    } as const;
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
      'review.new_round': ['agent'], 'workflow.run.start': ['agent'],
    } });
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'tester-finding', accountId: 'account', reviewId: 'review',
      findingIdentity: 'b'.repeat(64), workspace: { machineId: 'machine', path: '/repo' }, sessionId: 'tester-session',
      body: 'Saved filter disappeared', bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'tester-finding', transitions: [],
      anchor: { kind: 'finding', runId: 'builtin-run', findingId: 'filter' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1 });
    const address = { scenarioId: 'filters', stepId: 'reopen', targetId: 'phone', occurrence: 1, attempt: 1 };
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 },
      freshSessionId: () => `tester-session-${++sessionNumber}`,
      machineAdmission, actionsSettings,
      workflowRunAccess: runId => runId === viewerOfRun ? 'view' : 'owner',
      sessionInputEnqueue: async request => {
        inputs.push({ sessionId: request.sessionId, text: request.text, scope: request.reviewVerification });
        return { status: 'accepted', localId: `tester-input-${inputs.length}` };
      },
      readTryItView: async ({ browserSessionId }) => {
        const failed = inputs.find(input => input.sessionId === browserSessionId)?.scope?.tryIt?.profileId === 'billing-profile';
        return { machineName: 'QA computer',
          recordings: [{ recordingId: browserSessionId, sessionId: browserSessionId, coverage: 'partial',
            chapters: ['reopen', 'save'].map((chapterId, index) => ({ v: 1, chapterId, actionKind: 'check' as const,
              requesterClass: 'agent' as const, status: 'succeeded' as const, diagnosticsRefs: [],
              startOffsetMs: index * 100, endOffsetMs: (index + 1) * 100,
            })),
          }],
          actions: [{
            requestId: 'host-check', actionId: 'browser.automation.check', status: 'succeeded', timelineEntryId: 'reopen',
            pageUrl: failed ? 'https://ledger.example.test/filters?sort' : 'https://ledger.example.test/my-saved-filters',
            check: { met: repaired || !failed, expected: 'Saved filter', observed: failed && !repaired ? 'All statuses' : 'Saved filter' },
          }, {
            requestId: 'save-check', actionId: 'browser.automation.check', status: 'succeeded', timelineEntryId: 'save',
            check: { met: true, expected: 'Saved filter', observed: 'Saved filter' },
          }],
        };
      },
      session: (stepId) => {
        const failed = stepId === 'step-1-reviewer-1';
        const targetId = failed ? 'phone' : 'desktop';
        return { reviewOutcome: 'complete', summary: 'Tried saved filters', findings: failed && !repaired ? [{
          id: 'filter', title: 'Saved filter disappeared', summary: 'The saved filter was missing after reopen.',
          severity: 'high', category: 'correctness', tryItStep: address,
        }] : [], questions: [], assumptions: [],
        tryIt: { scenarios: [{ scenarioId: 'filters', title: 'Saved filters', steps: [
          { stepId: 'open', title: 'Open filters', targetId, verdict: 'passed', requestIds: [] },
          { stepId: 'reopen', title: 'Reopen Ledger', targetId, verdict: 'passed',
            requestIds: failed ? ['host-check', 'unknown-request'] : ['host-check'] },
          { stepId: 'unassigned', title: 'Unassigned size', targetId: failed ? 'desktop' : 'phone',
            verdict: 'failed', requestIds: ['host-check'] },
        ] }, ...(failed ? [
          { scenarioId: 'save', title: 'Save a filter', steps: [
            { stepId: 'save', title: 'Save the filter', targetId, verdict: 'passed', requestIds: ['save-check'] },
          ] },
          { scenarioId: 'export', title: 'Export filters', steps: [
            { stepId: 'export', title: 'Export the list', targetId, verdict: repaired ? 'passed' : 'could_not_do', requestIds: [] },
          ] },
          { scenarioId: 'archive', title: 'Archive a filter', steps: [
            { stepId: 'archive', title: 'Archive the filter', targetId, verdict: 'not_run', requestIds: [] },
          ] },
        ] : [])], notCovered: ['Export'] } };
      },
      commentWrite: async (_actionId, input) => { writes.push(input); return { comment }; },
    });
    const reviewer = { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'path', path: '/repo' }, agentTarget, permissionMode: 'yolo' } };
    const testerInstructions = "Use the test invoice and don't send mail. Try opening, reopening, saving, and exporting filters.";
    const step = { kind: 'try', instructions: testerInstructions,
      reviewers: [{ ...reviewer, targetIds: ['phone'] }, { ...reviewer, targetIds: ['desktop'] }],
      tryIt: { app: { url: 'https://ledger.example.test', name: 'Ledger' }, targets: [
        { targetId: 'phone', kind: 'browser', viewport: { width: 412, height: 839 } },
        { targetId: 'desktop', kind: 'browser', viewport: { width: 1920, height: 1080 } },
      ] } };
    const request = { sessionId: 'origin', cwd: workspace.directory, scope: 'repository',
      reviewers: [reviewer], instructions: 'Try the app', steps: [
        { ...step, reviewers: [step.reviewers[0]], tryIt: { ...step.tryIt, signIn: { profileId: 'billing-profile', name: 'Billing tester' } } },
        { ...step, reviewers: [step.reviewers[1]], tryIt: { ...step.tryIt, signIn: { profileId: 'support-profile', name: 'Support tester' } } },
      ] };
    const reviewInput = ReviewStartInputSchema.parse(request);
    for (const targetIds of [[], ['unknown']]) {
      expect(ReviewStartInputSchema.safeParse({ ...request, steps: [{ ...step, reviewers: [{ ...reviewer, targetIds }] }] }).success).toBe(false);
    }
    expect(ReviewStartInputSchema.safeParse({ ...request, reviewers: [{ ...reviewer, targetIds: ['phone'] }] }).success).toBe(false);
    expect(ReviewStartInputSchema.safeParse({ ...request, steps: [
      { kind: 'verify', instructions: step.instructions, reviewers: step.reviewers },
    ] }).success).toBe(false);
    const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' },
    } as const;
    if (assignment === 'authored Workflow') {
      const binding = await h.admitReview(reviewInput);
      const built = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
      await expect(h.run(built.definition, built.inputs)).rejects.toThrow('"reason":"review_output_unavailable"');
      expect(inputs).toEqual([]);
      expect(h.store.list()).toContainEqual(expect.objectContaining({
        blockId: 'step-1-reviewer-1', lifecycle: 'failed', reason: 'invalid_reference_scope',
      }));
      return;
    }
    const start = await h.executeAction('review.start', reviewInput, ui);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!start.ok) throw new Error('Try it start declined');
    const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: unknown };
    const binding = ReviewRoundBindingV1Schema.parse(reviewRound);
    await expect(h.runRetained(run.id)).resolves.toMatchObject({ state: 'succeeded' });
    const outcomes = [
      { reviewerId: 'step-1-reviewer-1', tryIt: { appName: 'Ledger', machineName: 'QA computer', signInName: 'Billing tester', targets: [{ targetId: 'phone' }], steps: expect.arrayContaining([expect.objectContaining({ verdict: 'passed' }),
        expect.objectContaining({ stepId: 'reopen', verdict: 'failed', pageUrl: 'https://ledger.example.test/filters?sort',
          actions: [expect.objectContaining({ requestId: 'host-check' })], expected: 'Saved filter', observed: 'All statuses',
          reason: expect.stringContaining('unknown-request') })]),
        notCovered: ['Export'] } },
      { reviewerId: 'step-2-reviewer-1', tryIt: { appName: 'Ledger', machineName: 'QA computer', signInName: 'Support tester',
        targets: [{ targetId: 'desktop' }], steps: [{ verdict: 'passed' },
          { stepId: 'reopen', verdict: 'passed', pageUrl: 'https://ledger.example.test/my-saved-filters' }] } },
    ];
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject(outcomes);
    const prompts = inputs.map(input => input.text);
    expect(prompts).toEqual(expect.arrayContaining([
      expect.stringContaining('"targetId":"phone","kind":"browser","viewport":{"width":412,"height":839}'),
      expect.stringContaining('"targetId":"desktop","kind":"browser","viewport":{"width":1920,"height":1080}'),
    ]));
    for (const prompt of prompts) expect(prompt.includes('"targetId":"phone"') && prompt.includes('"targetId":"desktop"')).toBe(false);
    expect(inputs).toHaveLength(2);
    for (const { sessionId, text, scope } of inputs) {
      const match = text.match(/^Try only these targets in this Session's Browser: (.+)[.]$/m);
      if (!match) throw new Error('Try it prompt did not name the assigned Browser target');
      const targets: Array<{ viewId: string }> = JSON.parse(match[1]!);
      expect(scope).toEqual({ reviewId: binding.reviewId, verify: true, tryIt: {
        browserSessionId: sessionId, origin: 'https://ledger.example.test', viewIds: targets.map(target => target.viewId),
        profileId: text.includes('"targetId":"phone"') ? 'billing-profile' : 'support-profile',
      } });
    }
    expect(writes).toEqual([expect.objectContaining({ evidence: expect.arrayContaining([{
      kind: 'tryIt', ...binding, ...address, reviewerId: 'step-1-reviewer-1',
    }]) })]);

    const machineContext = { ...ui, externalActionTarget: { kind: 'machine', machineId: workspace.machineId } } as const;
    const caller = { kind: 'session' as const, sessionId: 'origin', starterDepth: 0, turnDepth: 0 };
    const project = { machineId: workspace.machineId, directory: workspace.directory };
    const agentContext = {
      ...machineContext, surface: 'agent', authority: 'account_automation', actionCaller: caller, machineAdmission,
      verifyMachineAdmissionCurrent: async () => true,
      externalActionTarget: { kind: 'machine', machineId: workspace.machineId, project },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      agentStartContext: { caller, baseline: { ...project, configuration: { permissionMode: 'read-only' } },
        roles: {}, callerPermissionCeiling: 'read-only', ledSubtreeSessionIds: [], workDepthLimit: 4 },
    } satisfies ActionExecutorContext;
    const admitAnother = async (runId: string, tryItScope: 'everything' | 'failed_only') => {
      const result = await h.executeAction('review.new_round', { runId, continuedReviewId: binding.reviewId, tryItScope },
        tryItScope === 'failed_only' ? agentContext : machineContext);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created', run: { ownerAccountId: 'account' } } });
      if (!result.ok) throw new Error('Try it continuation declined');
      const id = (result.result as { run: { id: string } }).run.id;
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      return id;
    };
    const startAnother = async (runId: string, tryItScope: 'everything' | 'failed_only') => {
      const id = await admitAnother(runId, tryItScope);
      await expect(h.runRetained(id)).resolves.toMatchObject({ state: 'succeeded' });
      return id;
    };
    const repeated = await startAnother(run.id, 'everything');
    expect((await h.readReview(binding.reviewId))?.rounds).toMatchObject([
      { ordinal: binding.roundOrdinal, reviewerOutcomes: outcomes },
      { ordinal: binding.roundOrdinal + 1, reviewerOutcomes: outcomes },
    ]);
    const before = (await h.readReview(binding.reviewId))!.rounds;
    viewerOfRun = repeated;
    try {
      await expect(h.executeAction('review.new_round', { runId: repeated, continuedReviewId: binding.reviewId, tryItScope: 'failed_only' },
        machineContext)).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
    } finally {
      viewerOfRun = undefined;
    }
    expect((await h.readReview(binding.reviewId))!.rounds).toEqual(before);
    const from = (ref: { scenarioId: string; stepId: string; targetId: string }) => ({
      ...ref, occurrence: 1, attempt: 1, reviewId: binding.reviewId, roundOrdinal: binding.roundOrdinal + 1,
      reviewerId: ref.targetId === 'phone' ? 'step-1-reviewer-1' : 'step-2-reviewer-1',
    });
    const saved = from({ scenarioId: 'save', stepId: 'save', targetId: 'phone' });
    const clean = from({ scenarioId: 'filters', stepId: 'reopen', targetId: 'desktop' });
    const notRun = from({ scenarioId: 'archive', stepId: 'archive', targetId: 'phone' });
    const retried = await startAnother(repeated, 'failed_only');
    repaired = true;
    const repairedRun = await startAnother(retried, 'failed_only');
    const after = (await h.readReview(binding.reviewId))!.rounds;
    expect(after.slice(0, 2)).toEqual(before);
    expect(inputs).toHaveLength(6);
    for (const prompt of inputs.slice(4).map(input => input.text)) {
      expect(prompt).toContain(testerInstructions);
      expect(prompt.slice(prompt.indexOf(testerInstructions) + testerInstructions.length))
        .toContain('Try only these expectations');
      expect(prompt).toContain('"scenarioId":"filters"');
      expect(prompt).toContain('"scenarioId":"export"');
      expect(prompt).not.toContain('"scenarioId":"save"');
      expect(prompt).not.toContain('"scenarioId":"archive"');
      expect(prompt).not.toContain('"targetId":"desktop"');
    }
    for (const [index, round] of after.slice(2).entries()) {
      const billingRecording = inputs[2]!.sessionId;
      const supportRecording = inputs[3]!.sessionId;
      expect(round.reviewerOutcomes).toMatchObject([
        { reviewerId: 'step-1-reviewer-1', tryIt: {
          recordings: expect.arrayContaining([expect.objectContaining({ recordingId: billingRecording, sessionId: billingRecording })]),
          steps: expect.arrayContaining([
            expect.objectContaining({ stepId: 'reopen', verdict: index === 0 ? 'failed' : 'passed' }),
            expect.objectContaining({ stepId: 'export', verdict: index === 0 ? 'could_not_do' : 'passed' }),
            expect.objectContaining({ stepId: 'save', verdict: 'passed', carriedFrom: saved,
              moments: [{ recordingId: billingRecording, chapterId: 'save' }] }),
            expect.objectContaining({ stepId: 'archive', verdict: 'not_run', carriedFrom: notRun }),
          ]),
        } },
        { reviewerId: 'step-2-reviewer-1', tryIt: {
          recordings: [expect.objectContaining({ recordingId: supportRecording, sessionId: supportRecording })],
          steps: expect.arrayContaining([
            expect.objectContaining({ stepId: 'reopen', verdict: 'passed', carriedFrom: clean,
              moments: [{ recordingId: supportRecording, chapterId: 'reopen' }] }),
          ]),
        } },
      ]);
      expect(round.reviewerOutcomes?.[1]?.runId).toBeUndefined();
    }
    const empty = await admitAnother(repairedRun, 'failed_only');
    await expect(h.runRetained(empty)).resolves.toMatchObject({ state: 'interrupted', reason: 'review_reviewer_retry_unavailable' });
    expect((await h.readReview(binding.reviewId))!.rounds).toEqual(after);
    expect(inputs).toHaveLength(6);
  });

  it('tries and reopens the same expectations at two Browser sizes for one tester', async () => {
    const targetSizes = {
      phone: { width: 390, height: 844 },
      desktop: { width: 1360, height: 840 },
    };
    const targets = Object.entries(targetSizes).map(([targetId, viewport]) => ({ targetId, kind: 'browser' as const, viewport }));
    const turns: Array<{ text: string; opens: Array<ReturnType<typeof BrowserOpenViewCommandV1Schema.parse>> }> = [];
    let repaired = false;
    let sessionNumber = 0;
    const stepsFor = (targetId: string) => ['filters', 'invoices'].map(scenarioId => ({
      scenarioId, targetId, stepId: 'check', requestId: `${targetId}-${scenarioId}`,
      title: scenarioId === 'filters' ? 'Saved filters survive reopening' : 'Invoices remain visible',
    }));
    const h = harness({
      useWorkflowActionIngress: true,
      freshSessionId: () => `size-tester-${++sessionNumber}`,
      sessionInputEnqueue: async request => {
        const opens = targets.flatMap(({ targetId }) => {
          const prefix = `- "${targetId}", open: browser.view.open `;
          const line = request.text.split('\n').find(value => value.startsWith(prefix));
          return line ? [BrowserOpenViewCommandV1Schema.parse({
            ...JSON.parse(line.slice(prefix.length)), browserSessionId: request.sessionId,
          })] : [];
        });
        turns.push({ text: request.text, opens });
        expect(request.reviewVerification?.tryIt?.viewIds).toEqual(opens.map(({ viewId }) => viewId));
        return { status: 'accepted', localId: `size-input-${turns.length}` };
      },
      readTryItView: async ({ browserSessionId, viewId }) => {
        const open = turns.at(-1)?.opens.find(item => item.viewId === viewId && item.browserSessionId === browserSessionId);
        if (!open || open.target.kind !== 'externalUrl') throw new Error('Try it did not open the addressed Browser test view');
        const { targetId } = open.target;
        const viewport = open.emulation?.kind === 'custom'
          ? { width: open.emulation.width, height: open.emulation.height } : undefined;
        const actions = stepsFor(targetId).map(({ requestId, scenarioId, title }) => ({
          requestId, actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, status: 'succeeded' as const,
          input: { v: 1, browserSessionId, viewId, navigationGeneration: 0, automationRequestId: requestId,
            actionKind: 'check', requestedBy: 'agent', requesterRef: { kind: 'session', id: browserSessionId },
            timeoutMs: 2000, payload: { locator: `#${scenarioId}`, expect: { kind: 'count', value: 1 } } },
          timelineEntryId: requestId,
          check: { met: repaired || targetId !== 'phone' || scenarioId !== 'filters', expected: title },
        }));
        const end = targetId === 'phone' ? 100 : 200;
        return { viewport, actions, recordings: [{
          recordingId: viewId, sessionId: browserSessionId, coverage: 'complete',
          mediaRef: { refKind: 'sessionMedia', mediaId: viewId, mediaKind: 'video', mimeType: 'video/webm', sizeBytes: 500 },
          chapters: actions.map(({ requestId }, index) => ({ v: 1, chapterId: requestId, actionKind: 'check',
            requesterClass: 'agent', status: 'succeeded', diagnosticsRefs: [],
            startOffsetMs: index * 100 + end - 20, endOffsetMs: index * 100 + end, stillOffsetMs: index * 100 + end - 5,
          })),
        }] };
      },
      session: () => ({
        reviewOutcome: 'complete', summary: 'Tried saved filters', findings: [], questions: [], assumptions: [],
        tryIt: { scenarios: ['filters', 'invoices'].flatMap(scenarioId => {
          if (repaired && scenarioId !== 'filters') return [];
          const tried = (repaired ? ['phone'] : ['phone', 'desktop']).flatMap(stepsFor).filter(step => step.scenarioId === scenarioId);
          return [{ scenarioId, title: tried[0]!.title, steps: tried.map(({ targetId, stepId, title, requestId }) =>
            ({ stepId, title, targetId, verdict: 'passed', requestIds: [requestId] })) }];
        }), notCovered: [] },
      }),
    });
    const tester = { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
      directory: { kind: 'path', path: workspace.directory }, agentTarget, permissionMode: 'read-only' } };
    const context = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' },
    } as const;
    const start = await h.executeAction('review.start', ReviewStartInputSchema.parse({
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', reviewers: [tester], instructions: 'Try Ledger',
      steps: [{ kind: 'try', instructions: 'Check saved filters and visible invoices at both sizes', reviewers: [tester],
        tryIt: { app: { url: 'https://ledger.example.test' }, targets } }],
    }), context);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!start.ok) throw new Error('Try it start declined');
    const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: unknown };
    const binding = ReviewRoundBindingV1Schema.parse(reviewRound);
    await expect(h.runRetained(run.id)).resolves.toMatchObject({ state: 'succeeded' });
    expect(turns).toHaveLength(1);
    const [phone, desktop] = turns[0]!.opens;
    const outcome = (await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes?.[0];
    const report = outcome?.tryIt;
    expect(report?.targets).toMatchObject(targets);
    if (!outcome || !report || !phone || !desktop) throw new Error('Try it did not retain both targets in one tester report');
    expect(phone.viewId).not.toBe(desktop.viewId);
    expect(projectReviewTryItExpectationsV1(report).filter(item => item.scenarioId === 'filters')).toMatchObject([
      { title: 'Saved filters survive reopening', targetId: 'phone', verdict: 'failed',
        steps: [{ moments: [{ recordingId: phone.viewId, chapterId: 'phone-filters' }] }] },
      { title: 'Saved filters survive reopening', targetId: 'desktop', verdict: 'passed',
        steps: [{ moments: [{ recordingId: desktop.viewId, chapterId: 'desktop-filters' }] }] },
    ]);

    const filters = selectReviewComparisonScenariosV1(report).filter(item => item.scenarioId === 'filters');
    const capture = await h.executeAction(WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1, {
      kind: 'review', ...binding, reviewerId: outcome.reviewerId, scenarios: filters,
    }, context);
    expect(capture, JSON.stringify(capture)).toMatchObject({ ok: true });
    if (!capture.ok) throw new Error('Try it Save as test capture declined');
    const [phoneDraft, desktopDraft] = WorkflowReviewCaptureResultV1Schema.parse(capture.result).drafts;
    const browserOpenBody = (viewport: (typeof targets)[number]['viewport']) => [
      expect.objectContaining({ input: expect.objectContaining({ emulation: { kind: 'literal', value: { kind: 'custom', ...viewport } } }) }),
    ];
    for (const [saved, viewport] of [[phoneDraft, targetSizes.phone], [desktopDraft, targetSizes.desktop]] as const) {
      expect(saved?.definition).toMatchObject({ purpose: 'test',
        inputs: expect.arrayContaining([{ name: 'browser_size', required: false, valueType: 'json', default: { kind: 'custom', ...viewport } }]),
        blocks: [
          { body: [{ input: { emulation: { kind: 'input', name: 'browser_size' } } }] },
          { actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 },
        ],
      });
    }
    expect(captureReviewComparisonWorkflowV1(report, new Map(), 'https://base.ledger.example.test', filters)?.definition.blocks[0])
      .toMatchObject({ kind: 'parallel', branches: [
        { blocks: expect.arrayContaining([expect.objectContaining({ body: browserOpenBody(targetSizes.phone) })]) },
        { blocks: expect.arrayContaining([expect.objectContaining({ body: browserOpenBody(targetSizes.desktop) })]) },
      ] });
    const comparison = projectReviewBeforeAfterV1(report, { kind: 'unavailable', reason: 'run_not_found' });
    expect(comparison.steps.filter(({ address }) => address.scenarioId === 'filters')).toMatchObject([
      { address: { targetId: 'phone' }, after: { recordingId: phone.viewId, atMs: 95 } },
      { address: { targetId: 'desktop' }, after: { recordingId: desktop.viewId, atMs: 195 } },
    ]);

    repaired = true;
    const again = await h.executeAction('review.new_round', { runId: run.id, continuedReviewId: binding.reviewId, tryItScope: 'failed_only' },
      { ...context, externalActionTarget: { kind: 'machine', machineId: workspace.machineId } });
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!again.ok) throw new Error('Try it retry declined');
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    await expect(h.runRetained((again.result as { run: { id: string } }).run.id)).resolves.toMatchObject({ state: 'succeeded' });
    expect(turns).toHaveLength(2);
    expect(turns[1]!.opens.map(open => open.target)).toMatchObject([{ targetId: 'phone' }]);
    const guidance = turns[1]!.text.split('\n').find(line => line.startsWith('Try only these expectations on this retry.'));
    expect(JSON.parse(guidance!.slice(guidance!.indexOf('[{')))).toMatchObject([{ scenarioId: 'filters', targetId: 'phone',
      steps: [{ stepId: 'check' }] }]);
    const reopened = (await h.readReview(binding.reviewId))?.rounds;
    expect(reopened?.[0]?.reviewerOutcomes?.[0]?.tryIt).toEqual(report);
    const retried = reopened?.[1]?.reviewerOutcomes?.[0]?.tryIt;
    expect(retried?.recordings).toEqual(expect.arrayContaining([
      expect.objectContaining({ targetId: 'phone', recordingId: turns[1]!.opens[0]!.viewId,
        mediaRef: expect.objectContaining({ mediaId: turns[1]!.opens[0]!.viewId }) }),
      expect.objectContaining({ targetId: 'desktop', recordingId: desktop.viewId,
        mediaRef: expect.objectContaining({ mediaId: desktop.viewId }) }),
    ]));
    expect(retried?.steps).toHaveLength(4);
    expect(retried?.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ scenarioId: 'filters', targetId: 'phone', verdict: 'passed',
        moments: [{ recordingId: turns[1]!.opens[0]!.viewId, chapterId: 'phone-filters' }] }),
      expect.objectContaining({ scenarioId: 'filters', targetId: 'desktop', verdict: 'passed',
        carriedFrom: expect.objectContaining({ ...binding, targetId: 'desktop' }),
        moments: [{ recordingId: desktop.viewId, chapterId: 'desktop-filters' }] }),
      expect.objectContaining({ scenarioId: 'invoices', targetId: 'phone', verdict: 'passed',
        carriedFrom: expect.objectContaining({ ...binding, targetId: 'phone' }),
        moments: [{ recordingId: phone.viewId, chapterId: 'phone-invoices' }] }),
    ]));
  });

  it.each([
    ['failed_only', undefined], ['everything', undefined], ['reviewerIds', undefined],
    ['failed_only', 'failed'], ['failed_only', 'cancelled'],
    ['reviewerIds', 'failed'], ['reviewerIds', 'cancelled'],
  ] as const)('recovers the %s round through the signed Review root (preparation: %s)', async (tryItScope, priorEnd) => {
    let sourceAccess: 'owner' | 'view' = 'owner';
    let sessionNumber = 0;
    let beforeReviewComparison: (() => Promise<boolean>) | undefined;
    const h = harness({
      emptyReviewComparison: async () => await beforeReviewComparison?.() ?? false,
      workflowRunAccess: () => sourceAccess,
      useWorkflowActionIngress: true,
      actionAutomations: createEmptyActionAutomationPort('account'),
      freshSessionId: () => `tester-session-${++sessionNumber}`,
      session: () => ({
        reviewOutcome: 'complete', summary: 'Could not open Ledger', findings: [], questions: [], assumptions: [],
        tryIt: { scenarios: [{ scenarioId: 'ledger', title: 'Ledger', steps: [{
          stepId: 'open', title: 'Open Ledger', targetId: 'phone', verdict: 'could_not_do', requestIds: [],
          reason: 'Browser was unavailable',
        }] }], notCovered: [] },
      }),
    });
    const tester = { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
      directory: { kind: 'path', path: workspace.directory }, agentTarget, permissionMode: 'read-only' } };
    const start = await h.executeAction('review.start', ReviewStartInputSchema.parse({
      sessionId: 'origin', cwd: workspace.directory, scope: priorEnd ? 'changes' : 'repository', reviewers: [tester], instructions: 'Try Ledger',
      steps: [{ kind: 'try', instructions: 'Open Ledger', reviewers: [{ ...tester, targetIds: ['phone'] }],
        tryIt: { app: { url: 'https://ledger.example.test', name: 'Ledger' },
          targets: [{ targetId: 'phone', kind: 'browser', viewport: { width: 390, height: 844 } }] },
      }],
    }), { surface: 'ui', authority: 'present_user', callerPermissionMode: 'read-only', serverId: 'home',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' } });
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!start.ok) throw new Error('Try it start declined');
    const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: unknown };
    const { reviewId } = ReviewRoundBindingV1Schema.parse(reviewRound);
    await expect(h.runRetained(run.id)).resolves.toMatchObject({ state: 'succeeded' });
    const first = (await h.readReview(reviewId))?.rounds;
    expect(first?.[0]?.reviewerOutcomes?.flatMap(outcome => outcome.tryIt?.steps ?? [])).toEqual([
      expect.objectContaining({ stepId: 'open', verdict: 'could_not_do' }),
    ]);

    const handlers = new Map<string, RpcHandler>();
    registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      machineId: workspace.machineId, currentServerId: 'home',
      resolveAccountId: async () => 'account', resolveInstallationId: () => 'installation-1',
      receivingCustody: testAccountActionCustody,
      externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair().secretKey,
      // Home's signature/currentness check is the network boundary.
      verifyExecutionAuthorization: async () => true,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      executor: { execute: h.executeAction },
    });
    const target = { kind: 'machine' as const, machineId: workspace.machineId };
    const receiveSigned = async (actionId: 'review.new_round' | 'workflow.run.start', requestId: string, input: JsonValue) => {
      const dispatch = authorizedDispatch({
        actionId,
        envelope: { v: 1, target, requestId, input },
        principal: { accountId: 'account', authentication: { kind: 'account', tokenEpoch: 1 }, authority: 'present_user' },
        placement: { machineId: workspace.machineId, target },
      });
      const receive = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!;
      const result = parseExternalActionDaemonDispatchResultV1(
        await receive(dispatch, { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal }));
      if (result?.kind !== 'response' || result.prepared.response.v !== 1) {
        throw new Error(`The signed Action response was not a plain relay response: ${JSON.stringify(result)}`);
      }
      return result.prepared.response.execution;
    };
    const startAgain = (requestId: string, runId = run.id, reachesDaemon = true) => reachesDaemon
      ? receiveSigned('review.new_round', requestId,
      { runId, continuedReviewId: reviewId,
        ...(tryItScope === 'reviewerIds' ? { reviewerIds: ['step-1-reviewer-1'] } : { tryItScope }) })
      : Promise.reject(new Error('Reply lost before delivery'));
    if (tryItScope === 'failed_only') {
      // The old App sent just this child. A valid requester and target do not supply the reviewed parent.
      await expect(receiveSigned('workflow.run.start', 'standalone-failed-only', {
        runId: globalThis.crypto.randomUUID(),
        source: { kind: 'inline', definition: { blocks: ['replay'] },
          replay: { runId: run.id, intent: 'another_round', tryItScope } },
      })).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
      sourceAccess = 'view';
      await expect(startAgain('viewer-retry')).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
      expect((await h.readReview(reviewId))?.rounds).toEqual(first);
      sourceAccess = 'owner';
    }
    // The first envelope is dropped before reaching the daemon. A second press still admits the round.
    await expect(startAgain('dropped-before-admission', run.id, false)).rejects.toThrow('Reply lost before delivery');
    expect((await h.readReview(reviewId))?.rounds).toEqual(first);
    const retried = await startAgain('owner-retry');
    expect(retried, JSON.stringify(retried)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!retried.ok) throw new Error('Try it retry declined');
    let retryRunId = (retried.result as { run: { id: string } }).run.id;
    const firstInvocations = h.sessionInputs.length;
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    if (priorEnd) {
      const preparing = Promise.withResolvers<void>();
      const releasePreparation = Promise.withResolvers<void>();
      const ui = { surface: 'ui' } as const;
      beforeReviewComparison = async () => {
        preparing.resolve();
        await releasePreparation.promise;
        return true;
      };
      const ending = h.runRetained(retryRunId);
      try {
        await Promise.race([preparing.promise, ending.then((result: unknown) => {
          throw new Error(`The Run ended before the comparison was captured: ${JSON.stringify(result)}`);
        })]);
        const preparingReplay = await startAgain('while-preparing');
        expect(preparingReplay, JSON.stringify(preparingReplay)).toMatchObject({
          ok: true, result: { admission: 'existing', run: { id: retryRunId } },
        });
        if (priorEnd === 'cancelled') {
          const opened = await h.executeAction('workflow.run.get', { runId: retryRunId }, ui);
          if (!opened.ok) throw new Error(JSON.stringify(opened));
          const { run } = opened.result as { run: { revision: number } };
          await expect(h.executeAction(WORKFLOW_RUN_CANCEL_ACTION_ID_V1,
            { runId: retryRunId, expectedRevision: run.revision }, ui))
            .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
        }
      } finally {
        releasePreparation.resolve();
        beforeReviewComparison = undefined;
      }
      // The failed prepare leaf retains its error and the parent Run goes to interrupted.
      await expect(ending).resolves.toMatchObject(priorEnd === 'failed'
        ? { state: 'interrupted', reason: 'no_changes_in_scope' }
        : { state: 'cancelled' });
      expect((await h.readReview(reviewId))?.rounds).toEqual(first);
      expect(h.sessionInputs).toHaveLength(firstInvocations);
      const replacement = await startAgain('after-unrecorded-prepare');
      expect(replacement, JSON.stringify(replacement)).toMatchObject({
        ok: true, result: { admission: 'created', run: { id: expect.any(String) } },
      });
      if (!replacement.ok) throw new Error('The next Try it run was refused');
      const replacementRunId = (replacement.result as { run: { id: string } }).run.id;
      expect(replacementRunId).not.toBe(retryRunId);
      retryRunId = replacementRunId;
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    }
    await expect(h.runRetained(retryRunId)).resolves.toMatchObject({ state: 'succeeded' });

    // The App did not receive that result. The dialog still sends the same source with a new request ID.
    const recovered = await startAgain('second-press');
    if (recovered.ok) {
      const receivedRunId = (recovered.result as { run: { id: string } }).run.id;
      if (receivedRunId !== retryRunId) {
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        await h.runRetained(receivedRunId);
      }
    }
    const rounds = (await h.readReview(reviewId))?.rounds;
    expect(rounds?.map(round => ({ ordinal: round.ordinal, runs: round.runs }))).toEqual([
      { ordinal: 1, runs: expect.arrayContaining([expect.objectContaining({ runId: run.id })]) },
      { ordinal: 2, runs: [expect.objectContaining({ kind: 'workflow', runId: retryRunId })] },
    ]);
    expect(h.sessionInputs).toHaveLength(firstInvocations + 1);
    expect(recovered, JSON.stringify(recovered)).toMatchObject({
      ok: true, result: { admission: 'existing', run: { id: retryRunId } },
    });

    // After using the returned round, the same control can start another round from its Run.
    const later = await startAgain('next-round', retryRunId);
    expect(later, JSON.stringify(later)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!later.ok) throw new Error('Later Try it round declined');
    const laterRunId = (later.result as { run: { id: string } }).run.id;
    expect(laterRunId).not.toBe(retryRunId);
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    await expect(h.runRetained(laterRunId)).resolves.toMatchObject({ state: 'succeeded' });
    expect((await h.readReview(reviewId))?.rounds.map(round => round.ordinal)).toEqual([1, 2, 3]);
    expect(h.sessionInputs).toHaveLength(firstInvocations + 2);
  });

  it('finishes executable coverage while a required human verdict remains visible without a Workflow hold', async () => {
    const principal = { kind: 'account' as const, accountId: 'account' };
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, reviewRequests: [
      { id: 'request', roundOrdinal: 1, principal, required: true, needsAccess: false },
    ] });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'person', principal, required: true }],
      instructions: 'Please review these changes' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    await expect(h.run(composed.definition, composed.inputs)).resolves.toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect(h.launches).toEqual([]);
    expect(h.sessionTargets).toEqual([]);
    expect(h.store.list().some(row => row.lifecycle === 'waiting_for_review')).toBe(false);
    expect(h.aggregateReads).toEqual([]);
    await expect(h.executeAction('review.get', { reviewId: binding.reviewId }, { surface: 'ui' })).resolves.toMatchObject({
      ok: true, result: { review: { state: 'completed' }, human: { requests: [{ required: true }],
        needsYou: { needsYou: true, requestedVerdict: true } } },
    });
  });
});
