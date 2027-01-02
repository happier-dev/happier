import { expect, it } from 'vitest';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { matchesAdmittedReviewVerificationAction } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { SessionUpdatePostInputV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { renderWorkflowSessionStepInput } from './sessionStepExecutor';

it.each([true, false])('tells the tester how to post each feature when the started Review explores the app: %s', exploreApp => {
  const round = { reviewId: 'review', roundOrdinal: 1 };
  const reviewers = [{ kind: 'session', session: { serverId: 'home', sessionId: 'tester' } }];
  const { definition } = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ target: { kind: 'detached' }, changeType: 'uncommitted', base: { kind: 'none' },
    scope: 'repository', instructions: 'Start with payments.', reviewers, steps: [{ kind: 'try', instructions: 'Start with payments.', reviewers,
      tryIt: { app: { url: 'http://localhost:5173' }, targets: [{ targetId: 'laptop', kind: 'browser' }], ...(exploreApp ? { exploreApp } : {}) } }] }), round);
  const stage = definition.blocks.find(block => block.kind === 'parallel');
  const step = stage?.kind === 'parallel' ? stage.branches[0]!.blocks[0] : undefined;
  const handoff = step?.kind === 'step' ? step.input[1] : undefined;
  if (handoff?.kind !== 'literal') throw new Error('The tester step has no handoff');
  const prompt = renderWorkflowSessionStepInput({ invocationRecordId: 'invocation', result: { kind: 'text' },
    tryItExecutionAddress: { serverId: 'home', machineId: 'tester-machine' },
    input: { text: 'Start with payments.', values: [handoff.value, { reviewRound: round }] } });
  const example = prompt.match(/then go on with the next: (\{.*\})$/m)?.[1];
  expect(prompt.startsWith('Start with payments.')).toBe(true);
  expect(prompt).toContain('Do not start a second private fill for the same field.');
  expect(prompt).toContain('the secret was not entered');
  // Nobody answering in time says nothing about the app, so it never reads as a failed test.
  expect(prompt).toContain('Give that step could_not_do, never failed, and go on with what you can try without it.');
  expect(example === undefined).toBe(!exploreApp);
  if (example) expect(SessionUpdatePostInputV1Schema.safeParse(JSON.parse(example))).toMatchObject({ success: true });
  if (exploreApp) {
    expect(prompt).toContain('Before the first Browser step, read the existing feature pages under .happier/app/');
    expect(prompt).toContain('reuse that page’s file name without .md as name and scenarioId, and reuse its title');
    expect(prompt).toContain('Give a new name only to a feature the saved map does not already describe.');
  }
});

it('asks a Session reviewer for model findings while reserving persisted comment receipts for the host', () => {
  const prompt = renderWorkflowSessionStepInput({ input: { text: 'Inspect the change.', values: [
    { kind: 'review_session.v1', reviewerId: 'step-1-reviewer-1' },
    { reviewRound: { reviewId: 'review', roundOrdinal: 1 } },
  ] }, result: { kind: 'json', schema: zodSchemaToJsonSchemaObject(ReviewStartTerminalValueV1Schema) } });
  expect(prompt).toContain('"findings"');
  expect(prompt).toContain('"reviewOutcome"');
  expect(prompt).not.toContain('"commentIds"');
  expect(prompt).not.toContain('"perEngineOutcome"');
});

it('asks a Session reviewer for the complete current findings again on a new round', () => {
  const prompt = renderWorkflowSessionStepInput({ input: { text: 'Review total.ts again; the reducer still subtracts.', values: [
    { kind: 'review_session.v1', reviewerId: 'step-1-reviewer-1' },
    { reviewRound: { reviewId: 'review', roundOrdinal: 2 } },
  ] }, result: { kind: 'json', schema: zodSchemaToJsonSchemaObject(ReviewStartTerminalValueV1Schema) } });

  expect(prompt).toContain('complete current findings set');
  expect(prompt).toContain('including unresolved findings reported in previous rounds that still apply');
  expect(prompt).toContain('Do not omit a current finding merely because it was reported before');
});

it('leaves ordinary Session inputs free of review finding instructions', () => {
  const prompt = renderWorkflowSessionStepInput({ input: { text: 'Explain the module.', values: [] },
    roleInstructions: 'Be concise.', result: { kind: 'json', schema: { type: 'object' } } });

  expect(prompt).toContain('Be concise.\n\nExplain the module.');
  expect(prompt).not.toContain('complete current findings set');
  expect(prompt).not.toContain('quality.score');
});

it.each([['with a sign-in', { signIn: { profileId: 'work' } }], ['without one', {}]] as const)('hands a tester calls %s that its own admission and the Actions accept as they stand', (_name, signIn) => {
  const url = 'http://localhost:39430/invoices';
  const prompt = renderWorkflowSessionStepInput({ invocationRecordId: 'invocation',
    tryItExecutionAddress: { serverId: 'home', machineId: 'tester-machine' }, input: { text: 'Save a filter.', values: [
    { kind: 'review_session.v1', reviewerId: 'tester', tryIt: { app: { url }, ...signIn, targets: [
      { targetId: 'laptop', kind: 'browser', viewport: { width: 1280, height: 800 } }, { targetId: 'narrow', kind: 'browser', viewport: { width: 333, height: 700 } }] } },
    { reviewRound: { reviewId: 'review', roundOrdinal: 1 } },
  ] }, result: { kind: 'text' } });
  const views = JSON.parse(prompt.match(/Try only these targets[^\n]*: (\[.*\])/)![1]!) as { viewId: string }[];
  const scope = { reviewId: 'review', verify: true as const, tryIt: { browserSessionId: 'tester-session', viewIds: views.map(view => view.viewId),
    origin: 'http://localhost:39430', ...('signIn' in signIn ? { profileId: signIn.signIn.profileId } : {}) } };
  expect(prompt).toContain('I’m waiting for you to approve private entry for this field.');
  expect(prompt).toContain("Ask once and wait for the tool's answer");
  expect(prompt).toContain('"serverId":"home","machineId":"tester-machine"');
  const calls = [...prompt.replaceAll('<this Session ID>', 'tester-session').matchAll(/^- [^\n]*: (browser\.[\w.]+) (\{.*\})$/gm)];
  expect(calls.map(call => call[1])).toEqual([1, 2].flatMap(() => ['browser.view.open', 'browser.recording.start', 'browser.recording.stop']));
  const step: unknown = JSON.parse(prompt.replaceAll('<viewId>', views[0]!.viewId).match(/^Every browser\.automation call except status, cancelActive, and browser\.automation\.secret\.fill also takes (\{.*\}), with/m)![1]!);
  for (const actionKind of ['snapshot', 'navigate'] as const) {
    expect(getActionSpec(`browser.automation.${actionKind}`).inputSchema.safeParse({ ...step as object, actionKind,
      ...(actionKind === 'navigate' ? { payload: { url } } : {}) }), actionKind).toMatchObject({ success: true });
  }
  const act: { payload: Record<string, unknown> } = JSON.parse(prompt.match(/never beside it: (\{.*\}) for tap/)![1]!);
  const check: Record<string, unknown> = JSON.parse(prompt.match(/browser\.automation\.check payload looks like (\{.*\})\. To/)![1]!);
  const reload: Record<string, unknown> = JSON.parse(prompt.match(/browser\.automation\.reload with the payload (\{\})/)![1]!);
  for (const [actionKind, payload] of [['check', check], ['reload', reload], ['tap', act.payload], ['select', { ...act.payload, value: 'paid' }]] as const) {
    const spec = getActionSpec(`browser.automation.${actionKind}`);
    expect(spec.inputSchema.safeParse({ ...step as object, actionKind, payload }), actionKind).toMatchObject({ success: true });
  }
  for (const [, id, json] of calls) {
    const input: unknown = JSON.parse(json!);
    expect(getActionSpec(id as 'browser.view.open').inputSchema.safeParse(input), id).toMatchObject({ success: true });
    expect(matchesAdmittedReviewVerificationAction(scope, id!, input), id).toBe(true);
  }
});
