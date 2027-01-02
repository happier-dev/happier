import { describe, expect, it } from 'vitest';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '../actions/actionIdsBrowser.js';
import { readReviewBeforeAfterRunV1 } from '../actions/executor/review/beforeAfterRead.js';
import {
  BrowserAutomationActionResultV1Schema, type BrowserAutomationActionRequestV1, type BrowserCheckOutcomeV1,
} from '../browser/automation/v1.js';
import { WORKFLOW_BROWSER_CHECK_NOT_MET } from '../workflows/workflowOperationErrorCodeV1.js';
import type { WorkflowInvocationDetailV1 } from '../workflows/workflowProgressV1.js';
import * as capture from '../workflows/workflowReviewCaptureV1.js';
import { validateWorkflowDefinition } from '../workflows/workflowValidationV1.js';
import { projectReviewBeforeAfterV1, ReviewBeforeAfterReadV1Schema } from './reviewBeforeAfterV1.js';
import type { BrowserRecordingActionChapterV1 } from '../browser/recording/v1.js';
import type { ReviewTryItReportV1, ReviewTryItStepAddressV1, ReviewTryItStepResultV1 } from './reviewTryItV1.js';

const first = { scenarioId: 'ledger', targetId: 'desktop', row: 'one', attempt: 1, stepId: 'reload', occurrence: 1 };
const second = { ...first, occurrence: 2 };
const differentRow = { ...first, row: 'two' };
const differentAttempt = { ...first, attempt: 2 };
const differentTarget = { ...first, targetId: 'phone' };

function chapter(chapterId: string, at: number, status: BrowserRecordingActionChapterV1['status'] = 'succeeded'): BrowserRecordingActionChapterV1 {
  return { v: 1, chapterId, actionKind: 'check', status, startOffsetMs: at - 5, endOffsetMs: at,
    requesterClass: 'system', diagnosticsRefs: [] };
}

const steps = [first, second, differentRow, differentAttempt, differentTarget];
const sessionVideo = { refKind: 'sessionMedia', mediaId: 'head-video', mediaKind: 'video', mimeType: 'video/webm', sizeBytes: 500 } as const;

const report: ReviewTryItReportV1 = {
  v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }, { targetId: 'phone', kind: 'browser' }],
  scenarios: [{ scenarioId: 'ledger', title: 'Ledger' }], notCovered: [],
  steps: steps.map((step, index): ReviewTryItStepResultV1 => ({ ...step, title: 'Reload',
    verdict: 'passed', actions: [], moments: [{ recordingId: 'head-recording', chapterId: `head-${index}` }] })),
  recordings: [{ recordingId: 'head-recording', targetId: 'desktop', coverage: 'complete',
    sessionId: 'tester-session', mediaRef: sessionVideo, chapters: steps.map((_, index) => ({
      ...chapter(`head-${index}`, 10 * (index + 1)), ...(index === 0 ? { stillOffsetMs: 14 } : {}),
    })) }],
};

const base = { url: 'https://base.example', revision: null, run: { id: 'base-run', state: 'failed' as const } };
const download = { blobId: 'bc200519-bb58-439d-8a4c-fea35bbacef2', mime: 'video/webm', sizeBytes: 800, sha256: '0'.repeat(64) };
function filmChapter(chapterId: string, automationRequestId: string, at: number, status?: BrowserRecordingActionChapterV1['status']) {
  return { ...chapter(chapterId, at, status), automationRequestId };
}

const film = { status: 'kept' as const, download, chapters: [
  filmChapter('run-timeline-two', 'second-request', 120, 'failed'),
  chapter('second-request', 400),
  { ...filmChapter('run-timeline-one', 'first-request', 80), stillOffsetMs: 114 },
] };

function reached(address: ReviewTryItStepAddressV1, requestId: string) {
  return { address, requestIds: [requestId] };
}

describe('Review before and after moments', () => {
  it('uses the exact attempt, target, row and occurrence, and keeps a reached failed step', () => {
    const actual = projectReviewBeforeAfterV1(report, { base, invocationId: 'base-run', film,
      reached: [reached(first, 'first-request'), reached(second, 'second-request')] });
    expect(actual.steps).toEqual([
      { address: first, before: { kind: 'workflow_film', invocationId: 'base-run', download, startMs: 75, atMs: 114 },
        after: { kind: 'session_recording', sessionId: 'tester-session', recordingId: 'head-recording', mediaRef: sessionVideo, startMs: 5, atMs: 14 } },
      { address: second, before: { kind: 'workflow_film', invocationId: 'base-run', download, startMs: 115, atMs: 120 },
        after: { kind: 'session_recording', sessionId: 'tester-session', recordingId: 'head-recording', mediaRef: sessionVideo, startMs: 15, atMs: 20 } },
      { address: differentRow, before: { kind: 'unavailable', reason: 'not_run' }, after: expect.objectContaining({ atMs: 30 }) },
      { address: differentAttempt, before: { kind: 'unavailable', reason: 'not_run' }, after: expect.objectContaining({ atMs: 40 }) },
      { address: differentTarget, before: { kind: 'unavailable', reason: 'not_run' }, after: { kind: 'unavailable', reason: 'capture_unavailable' } },
    ]);
  });

  it('carries typed Run refusal and keeps the tester recording available', () => {
    const refused = { kind: 'unavailable', reason: 'run_not_found' } as const;
    const actual = projectReviewBeforeAfterV1(report, refused);
    expect(actual.base).toEqual(refused);
    expect(actual.steps[0]).toMatchObject({ before: refused, after: { kind: 'session_recording' } });
    expect(JSON.stringify(actual)).not.toContain('base.example');
  });

  it('keeps publication pending and refuses to bind ambiguous chapters', () => {
    const invocationId = 'base-run';
    const effects = [reached(first, 'first-request')];
    expect(projectReviewBeforeAfterV1(report, { base, invocationId, reached: effects, film: { status: 'saving' } }).steps[0]?.before)
      .toEqual({ kind: 'unavailable', reason: 'saving' });
    const legacy = { ...film, chapters: [chapter('first-request', 80)] };
    expect(projectReviewBeforeAfterV1(report, { base, invocationId, reached: effects, film: legacy }).steps[0]?.before)
      .toEqual({ kind: 'unavailable', reason: 'capture_unavailable' });
    const duplicates = { ...film, chapters: [...film.chapters, filmChapter('later-timeline', 'first-request', 300)] };
    expect(projectReviewBeforeAfterV1(report, { base, invocationId, reached: effects, film: duplicates }).steps[0]?.before)
      .toEqual({ kind: 'unavailable', reason: 'capture_unavailable' });
  });
});

describe('capturing a comparison Run', () => {
  const request = (actionKind: BrowserAutomationActionRequestV1['actionKind'], payload: BrowserAutomationActionRequestV1['payload']) => ({
    v: 1 as const, browserSessionId: 'tester-session', viewId: 'head', navigationGeneration: 1,
    automationRequestId: actionKind, requestedBy: 'agent' as const, actionKind, timeoutMs: 2000, payload,
    requesterRef: { kind: 'session' as const, id: 'tester-session' },
  });
  const held = (recorded: ReturnType<typeof request>, protection: 'unobserved' | 'protected' = 'unobserved') => ({
    requestId: recorded.automationRequestId, actionId: `browser.automation.${recorded.actionKind}`,
    status: 'succeeded' as const, withheldOperand: { protection },
  });
  const stored = (recorded: ReturnType<typeof request>) => ({
    requestId: recorded.automationRequestId, actionId: `browser.automation.${recorded.actionKind}`,
    status: 'succeeded' as const, input: recorded,
  });
  const step = (stepId: string, actions: ReviewTryItStepResultV1['actions'], scenarioId = first.scenarioId) => ({
    ...first, scenarioId, stepId, title: stepId, verdict: 'passed' as const, moments: [], actions,
  });
  const appUrl = 'https://base.example/start?run=one#anchor';
  const typing = request('type', { locator: '#name', text: 'Recovered name' });
  const navigating = request('navigate', { url: 'https://head.example//settings?tab=saved' });
  const typeAction = held(typing);
  const navigationAction = held(navigating);
  const checkAction = held(request('check', { locator: '#name', expect: { kind: 'value', value: 'Hidden value' } }));
  const reload = stored(request('reload', {}));
  const recovered = new Map([
    [typeAction, { request: typing, operand: { field: 'text', value: 'Recovered name' } }],
    [navigationAction, { request: navigating, operand: { field: 'url', value: 'https://head.example//settings?tab=saved' } }],
  ]);

  it.each([
    { viewport: { width: 412, height: 839 }, emulation: { kind: 'preset', presetId: 'phone' } },
    { viewport: { width: 1280, height: 799 }, emulation: { kind: 'custom', width: 1280, height: 799 } },
    { viewport: undefined, emulation: undefined },
  ])('opens saved tests and comparisons at the reported viewport $viewport', ({ viewport, emulation }) => {
    const source = { ...report, targets: [{ targetId: first.targetId, kind: 'browser' as const, viewport }],
      steps: [step('same step', [reload]), step('same step', [reload], 'elsewhere')] };
    const saved = capture.captureWorkflowReviewV1({ scenarios: capture.selectReviewComparisonScenariosV1(source) }, source);
    const open = expect.objectContaining({ kind: 'action', id: 'open_page', input: expect.any(Object) });
    for (const draft of saved.drafts) {
      expect(draft.definition?.blocks[0]).toMatchObject({ kind: 'group', body: [open] });
      const setup = draft.definition?.blocks[0];
      const page = setup?.kind === 'group' ? setup.body[0] : undefined;
      const fields = page?.kind === 'action' ? page.input : undefined;
      if (emulation) {
        expect(fields?.emulation).toEqual({ kind: 'input', name: 'browser_size' });
        expect(draft.definition?.inputs).toContainEqual({ name: 'browser_size', valueType: 'json', required: false, default: emulation });
      } else {
        expect(fields).not.toHaveProperty('emulation');
        expect(draft.definition?.inputs.some(input => input.name === 'browser_size')).toBe(false);
      }
    }
    const comparison = capture.captureReviewComparisonWorkflowV1(source, new Map(), appUrl);
    const parallel = comparison?.definition.blocks[0];
    expect(parallel?.kind).toBe('parallel');
    const pageIds = parallel?.kind === 'parallel' ? parallel.branches.map(({ blocks }) => {
      const setup = blocks[0];
      const page = setup?.kind === 'group' ? setup.body[0] : undefined;
      expect(page?.kind).toBe('action');
      const fields = page?.kind === 'action' ? page.input : undefined;
      if (emulation) expect(fields?.emulation).toEqual({ kind: 'literal', value: emulation });
      else expect(fields).not.toHaveProperty('emulation');
      return page?.id;
    }) : [];
    expect(pageIds).toHaveLength(2);
    expect(new Set(pageIds).size).toBe(2);
    expect(validateWorkflowDefinition(comparison!.definition).valid).toBe(true);
  });

  it('uses recovered operands privately and keeps a non-root navigation on the base origin', () => {
    const source = { ...report, appOrigin: 'https://head.example',
      steps: [step('name', [typeAction]), step('settings', [navigationAction])] };
    const captured = capture.captureReviewComparisonWorkflowV1(source, recovered, appUrl);
    expect(captured?.inputs).toEqual(expect.objectContaining({ app_url: appUrl }));
    expect(Object.values(captured?.inputs ?? {})).toEqual(expect.arrayContaining([
      { locator: '#name', text: 'Recovered name' }, { url: 'https://base.example//settings?tab=saved' },
    ]));
    expect(JSON.stringify(captured?.definition)).not.toMatch(/Recovered name|tab=saved/);
    expect(validateWorkflowDefinition(captured!.definition).valid).toBe(true);
  });

  it.each(['http://localhost:5173', undefined])('omits a navigation outside the confirmed app origin %s', appOrigin => {
    const inbox = request('navigate', { url: 'http://localhost:8025/inbox' });
    const inboxAction = held(inbox);
    const source = { ...report, appOrigin, steps: [
      step('inbox', [reload, inboxAction]), step('later', [reload]), step('second scenario', [reload], 'elsewhere'),
    ] };
    const operands = new Map([[inboxAction, { request: inbox, operand: { field: 'url', value: 'http://localhost:8025/inbox' } }]]);
    const captured = capture.captureReviewComparisonWorkflowV1(source, operands, appUrl);
    expect(capture.readReviewComparisonOmissionV1(captured?.inputs, source.steps[0])).toBe('needs_agent');
    expect(capture.readReviewComparisonOmissionV1(captured?.inputs, source.steps[1])).toBe('needs_agent');
    expect(JSON.stringify(captured?.definition)).not.toMatch(/"name":"(inbox|later)"/);
    expect(JSON.stringify(captured?.inputs)).not.toContain('/inbox');
    expect(captured?.definition.blocks).toMatchObject([{
      kind: 'parallel', branches: [{}, { blocks: expect.arrayContaining([expect.objectContaining({ name: 'second scenario' })]) }],
    }]);
  });

  it.each([
    [held(typing, 'protected'), 'protected_operand'],
    [typeAction, 'session_operand_unavailable'],
    [{ ...typeAction, withheldOperand: undefined, actionId: 'browser.automation.secret.fill' }, 'needs_saved_secret'],
    [{ ...typeAction, withheldOperand: undefined }, 'needs_agent'],
  ] as const)('omits the whole blocked step and all later steps for %j', (blocked, reason) => {
    const source = { ...report, steps: [step('first', [reload]), step('blocked', [reload, blocked]), step('later', [reload])] };
    const operands = new Map(blocked.withheldOperand?.protection === 'protected'
      ? [[blocked, { request: typing, operand: { field: 'text', value: 'Recovered name' } }]] : []);
    const captured = capture.captureReviewComparisonWorkflowV1(source, operands, appUrl);
    expect(JSON.stringify(captured)).not.toContain('Recovered name');
    expect(captured?.definition.blocks).toMatchObject([{
      kind: 'parallel', branches: [{ blocks: expect.arrayContaining([expect.objectContaining({ name: 'first' })]) }],
    }]);
    expect(JSON.stringify(captured?.definition)).not.toMatch(/"name":"(blocked|later)"/);
    expect(capture.readReviewComparisonOmissionV1(captured?.inputs, source.steps[1])).toBe(reason);
    expect(capture.readReviewComparisonOmissionV1(captured?.inputs, source.steps[2])).toBe(reason);
  });

  it('omits a withheld check, continues the scenario, and isolates active checks and page actions', () => {
    const check = stored(request('check', { locator: '#name', expect: { kind: 'text', match: 'equals', value: 'OK' } }));
    const source = { ...report, steps: [
      step('omitted check', [checkAction]), step('check and reload', [checkAction, reload]),
      step('live check', [check]), step('second scenario', [reload], 'elsewhere'),
    ] };
    const captured = capture.captureReviewComparisonWorkflowV1(source, new Map(), appUrl);
    expect(captured?.definition.blocks).toMatchObject([
      { kind: 'parallel', failurePolicy: 'collect_outcomes', maxConcurrent: 1, branches: [
        { blocks: expect.arrayContaining([
          expect.objectContaining({ kind: 'action', name: 'live check', onFailure: { then: 'continue' } }),
          expect.objectContaining({ kind: 'action', name: 'check and reload' }),
        ]) },
        { blocks: expect.arrayContaining([expect.objectContaining({ name: 'second scenario' })]) },
      ] },
    ]);
    expect(capture.readReviewComparisonOmissionV1(captured?.inputs, source.steps[0])).toBe('session_operand_unavailable');
    expect(capture.readReviewComparisonOmissionV1(captured?.inputs, source.steps[1])).toBeUndefined();
  });

  it.each(['absent', 'complete', 'missing check', 'duplicate check'] as const)(
    'reads the deciding Browser checks from Workflow history with a %s film', async filmCase => {
    const check = {
      ...stored(request('check', { locator: '#name', expect: { kind: 'text', match: 'equals', value: 'Head text' } })),
      actionId: BROWSER_AUTOMATION_CHECK_ACTION_ID_V1,
    };
    const source = { ...report, steps: [
      step('all met', [check, check]),
      step('unmet', [check, check, check]),
      step('original operand protected', [held(typingCheck(), 'protected'), check]),
      step('replayed operand protected', [check]),
      step('withheld', [checkAction]),
      { ...step('failed to run', [check]), verification: 'checked' as const },
      step('no check', [reload]),
      step('entered', [typeAction]),
      step('echoed', [check]),
    ] };
    function typingCheck() {
      return request('check', { locator: '#name', expect: { kind: 'value', value: 'Hidden value' } });
    }
    const captured = capture.captureReviewComparisonWorkflowV1(source, new Map([
      ...recovered,
      [checkAction, { request: typingCheck(), operand: { field: 'expect', value: 'Hidden value' } }],
    ]), base.url);
    if (!captured) throw new Error('Expected a comparison Workflow');

    const at = '2026-01-01T00:00:00.000Z';
    const rootId = 'root';
    const root: WorkflowInvocationDetailV1 = {
      parentRevision: 0,
      index: { id: rootId, runId: base.run.id, sequence: '0', parentRecordId: null, memberOrdinal: '0',
        attempt: '0', contentRevision: '0', lifecycle: 'failed', createdAt: at, updatedAt: at },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: rootId },
    };
    const details: WorkflowInvocationDetailV1[] = [];
    function record(stepIndex: number, actionIndex: number, actionId: string, outcome?: Omit<BrowserCheckOutcomeV1, 'expected'>) {
      const sequence = String(details.length + 1);
      const id = `invocation-${sequence}`;
      const requestId = `action-${sequence}`;
      const status = !outcome && actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 ? 'failed' : 'succeeded';
      const reason = status === 'failed' ? { code: 'runtime_unavailable' }
        : outcome?.met === false ? { code: WORKFLOW_BROWSER_CHECK_NOT_MET } : undefined;
      details.push({
        parentRevision: 0,
        index: { ...root.index, id, sequence, parentRecordId: rootId, memberOrdinal: sequence,
          lifecycle: reason ? 'failed' : 'completed' },
        progress: {
          kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: '0', logicalInvocationRecordId: id,
          invocationPath: {
            blockId: capture.reviewComparisonBlockIdV1(source.steps[stepIndex]!, actionIndex),
            scope: [{ kind: 'branch', blockId: 'comparison', branchId: 'scenario_1' }],
          },
          execution: { kind: 'action', actionId, localInputId: requestId, actionRequestId: requestId, input: {} },
          ...(reason ? { reason } : {}),
          result: BrowserAutomationActionResultV1Schema.parse({
            v: 1, automationRequestId: requestId, status, durationMs: 42, adapterKind: 'chromiumSidecar',
            fidelity: 'cdp', trustedInput: false, navigationGenerationBefore: 1, navigationGenerationAfter: 1,
            controlEpochBefore: 1, controlEpochAfter: 1,
            ...(outcome ? { check: { ...outcome, expected: 'Head text' } } : {}),
          }),
        },
      });
    }
    const recordCheck = (stepIndex: number, actionIndex: number, met: boolean, observed: string, reason?: BrowserCheckOutcomeV1['reason']) =>
      record(stepIndex, actionIndex, BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, { met, observed, ...(reason ? { reason } : {}) });
    recordCheck(0, 0, true, 'An earlier check');
    recordCheck(0, 1, true, 'All invoice statuses');
    recordCheck(1, 0, false, 'No saved filters on main');
    recordCheck(1, 1, false, 'A later unmet check');
    recordCheck(1, 2, true, 'A later met check');
    recordCheck(2, 1, true, 'Another check on the protected step');
    recordCheck(3, 0, false, 'protected element', 'protected element');
    recordCheck(4, 0, true, 'Hidden value');
    record(5, 0, BROWSER_AUTOMATION_CHECK_ACTION_ID_V1);
    record(6, 0, reload.actionId);
    record(7, 0, typeAction.actionId);
    recordCheck(8, 0, true, 'Welcome, Recovered name');

    const opened = await readReviewBeforeAfterRunV1(source, { runId: base.run.id, baseUrl: base.url }, async (id, input) => {
      switch (id) {
        case 'workflow.run.get':
          return { ok: true, result: {
            run: { ...base.run, sourceArtifactId: null, ownerAccountId: 'owner', visibleTeamId: null,
              origin: { kind: 'direct' }, revision: 0, machineId: 'machine', workflowCustodyState: 'pending',
              originDeliveryAckRevision: null, finishedAt: at, attentionSeenFailureAt: null, failureUnseen: false,
              invocationAttentionRequired: false, attentionRequired: false, availability: { pause: false,
                resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: false, disabledReasons: [] },
              createdAt: at, updatedAt: at },
            callerAccess: { canEdit: false }, definition: captured.definition, authoredDefinition: captured.definition,
            acceptedContext: { startedBy: 'user', source: { kind: 'inline' }, origin: { kind: 'direct' },
              inputs: captured.inputs, machineId: 'machine', executionTarget: { kind: 'session' },
              materializedLeaves: [], frozenChildren: {}, workspaceTarget: { project: { machineId: 'machine',
                directory: '/repo', checkoutRootPath: '/repo' } } },
            checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '20',
              frontier: { nextBlockOrdinal: 1, paused: false } },
          } };
        case 'workflow.run.invocations.get':
          // Only the check that observed "All invoice statuses" is missing or ambiguous.
          const chapters = details.map((_, index) => filmChapter(`moment-${index + 1}`, `action-${index + 1}`, 10 * (index + 1)));
          if (filmCase === 'missing check') chapters.splice(1, 1);
          if (filmCase === 'duplicate check') chapters.push(filmChapter('duplicate-check', 'action-2', 120));
          return { ok: true, result: { invocation: root, ...(filmCase !== 'absent' ? {
            film: { status: 'kept', download, chapters },
          } : {}) } };
        case 'workflow.run.invocations.list':
          expect(input).toMatchObject({ runId: base.run.id, includeContent: true });
          return { ok: true, result: { invocations: details.map(detail => detail.index), invocationDetails: details, parentRevision: 0 } };
        default:
          throw new Error(`Unexpected Workflow read: ${id}`);
      }
    });
    if (!opened.ok) throw new Error(opened.error);
    const result = ReviewBeforeAfterReadV1Schema.parse(opened.result);
    if (filmCase === 'complete') expect(result.steps[0]?.before).toMatchObject({ atMs: 20 });
    else expect(result.steps[0]?.before).toEqual({ kind: 'unavailable', reason: 'capture_unavailable' });
    if (filmCase !== 'absent') {
      expect(result.steps[1]?.before).toMatchObject({ atMs: 30 });
      expect(result.steps[5]?.before).toEqual({ kind: 'unavailable', reason: 'runtime_unavailable' });
      expect(result.steps[6]?.before).toMatchObject({ atMs: 100 });
    }
    expect(result.steps.map(value => 'beforeCheck' in value ? value.beforeCheck : undefined)).toEqual([
      { met: true, observed: 'All invoice statuses' },
      { met: false, observed: 'No saved filters on main' },
      undefined, undefined, undefined, undefined, undefined, undefined,
      { met: true, observed: 'Welcome, Recovered name' },
    ]);
  });
});
