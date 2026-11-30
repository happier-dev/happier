import { ScmComparisonSchema } from '@happier-dev/protocol/scm/comparison';
import type { ScmDiffSummaryReviewProvenance } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExecutionRunProfileStartParams } from '../ExecutionRunIntentProfile';
import { readCapturedScmComparison, type CapturedScmComparison } from '@/scm/comparisons/captureScmComparison';
import { buildDiffSummaryPrompt } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/buildDiffSummaryPrompt';
import { planDiffSummaryAnalysis } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/advanceDiffSummaryAnalysis';
import { ScmDiffSummaryProfile } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/ScmDiffSummaryProfile';
import { readOrCreateSavedScmResult } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/publishSavedScmDiffSummaryTurn';
import { readScmDiffSummaryIntent } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/readScmDiffSummaryIntent';
import { scmDiffSummaryResultStore } from '../../tasks/scmDiffSummary/results/resultStore';
import { collectReviewFindingCitations, presentReviewFindingCitations, findingCitationInstructions } from './reviewFindingCitations';

export { readReviewNarration } from './reviewNarrationContext';

/** Prepare an output turn for the incumbent reviewer, using U2/U3 admission and storage. */
export async function prepareReviewWalkthroughTurn(params: Readonly<{
  start: ExecutionRunProfileStartParams;
  comparisonId: string;
  capturedComparison?: CapturedScmComparison;
  provenance: ScmDiffSummaryReviewProvenance;
  findingsContext: string;
}>) {
  const original = readScmDiffSummaryIntent(params.start.intentInput);
  const cwd = typeof original.cwd === 'string' ? original.cwd : undefined;
  if (!cwd) throw new Error('The review has no captured repository scope');
  const captured = params.capturedComparison ?? await readCapturedScmComparison({ cwd, comparisonId: params.comparisonId,
    ...(params.start.sessionId ? { sessionId: params.start.sessionId } : {}) });
  const current = typeof original.resultId === 'string' ? await scmDiffSummaryResultStore.read({
    cwd, ...(params.start.sessionId ? { sessionId: params.start.sessionId } : {}), resultId: original.resultId,
  }) : null;
  if (current && !current.success) throw createActionExecuteFailureError({ ...current, ok: false });
  const patch = await ScmDiffSummaryProfile.prepareStartParams!({ cwd, sessionId: params.start.sessionId, capturedScmComparison: captured,
    request: { ...params.start, intent: 'scm_diff_summary', intentInput: {
      cwd, source: captured.comparison.source, comparisonId: captured.comparison.id, outputs: ['walkthrough'],
      ...(typeof original.outputLanguage === 'string' ? { outputLanguage: original.outputLanguage } : {}),
      ...(current?.success ? { resultId: current.result.resultId, expectedRevision: current.result.revision } : {}),
    } } });
  const input = readScmDiffSummaryIntent(patch?.intentInput);
  const preparedStart: ExecutionRunProfileStartParams = { ...params.start, intentInput: {
    ...original, ...input,
    ...(original.comparisonId === params.comparisonId && original.comparison !== undefined
      ? { comparison: original.comparison } : {}),
    reviewNarration: { ...readScmDiffSummaryIntent(original.reviewNarration),
      phase: 'writing', provenance: params.provenance },
  } };
  return prepareSavedReviewWalkthroughInput(preparedStart, params.provenance, params.findingsContext);
}

/** The already captured single-review path never starts another native Run. */
export async function prepareSavedReviewWalkthroughInput(start: ExecutionRunProfileStartParams,
  provenance: ScmDiffSummaryReviewProvenance, findingsContext: string) {
  const input: Record<string, unknown> = { ...readScmDiffSummaryIntent(start.intentInput) };
  delete input.scmAnalysis;
  const comparison = ScmComparisonSchema.parse(input.comparison);
  const saved = await readOrCreateSavedScmResult(start);
  if (saved.result.output.runId && saved.result.output.runId !== start.runId) {
    throw new Error('The saved review generator was replaced');
  }
  if (!saved.result.output.runId) {
    const bound = await scmDiffSummaryResultStore.bindRun({ ...saved.scope, expectedRevision: saved.result.revision,
      runId: start.runId, ...(saved.result.generator ? { generator: saved.result.generator } : {}) });
    if (!bound.success) throw createActionExecuteFailureError({ ...bound, ok: false });
    saved.result = bound.result;
  }
  const localId = `review-walkthrough:${start.runId}:${saved.result.revision}`;
  const narration = { ...readScmDiffSummaryIntent(input.reviewNarration), provenance, findingsContext };
  const reviewFindingCitations = collectReviewFindingCitations(narration, findingsContext);
  const begun = await scmDiffSummaryResultStore.beginInput({
    ...saved.scope, inputId: localId, expectedRevision: saved.result.revision, outputs: ['walkthrough'],
    reviewFindingCitations,
  });
  if (!begun.success) throw createActionExecuteFailureError({ ...begun, ok: false });
  const narrativeTask = [
    provenance.narrationMode === 'continued_review'
      ? 'Continue this review Run by writing the walkthrough. The findings were already published. Do not repeat the review.'
      : 'Write a walkthrough seeded from the published review findings. You are reading the diffs, not reviewing them.',
    'Use the latest review provenance supplied by the host input context.', findingCitationInstructions,
  ].join('\n\n');
  const evidenceContext = (() => { try { return JSON.stringify(presentReviewFindingCitations(JSON.parse(findingsContext), reviewFindingCitations)); }
    catch { return findingsContext; } })();
  const userInstructions = typeof input.instructions === 'string' ? input.instructions : undefined;
  const outputLanguage = typeof input.outputLanguage === 'string' ? input.outputLanguage : undefined;
  const instructions = buildDiffSummaryPrompt({ comparison,
    metadata: saved.result.output.metadata!, outputs: ['walkthrough'],
    files: comparison.inventory.files.map(file => ({ path: file.path, changeKind: file.changeKind,
      unifiedDiff: file.evidence.unifiedDiff, ...(file.binary !== null ? { binary: file.binary } : {}),
      ...(file.evidence.state === 'unavailable' ? { description: file.evidence.reason } : {}) })),
    instructions: userInstructions, taskInstructions: narrativeTask, evidenceContext, outputLanguage,
  });
  const planned = planDiffSummaryAnalysis({ comparison, metadata: saved.result.output.metadata!, outputs: ['walkthrough'],
    prompt: instructions, instructions: userInstructions, taskInstructions: narrativeTask, evidenceContext, outputLanguage,
    contextWindowTokens: typeof input.scmContextWindowTokens === 'number' ? input.scmContextWindowTokens : undefined,
    maxInputUnicodeCharacters: typeof input.scmMaxInputUnicodeCharacters === 'number' ? input.scmMaxInputUnicodeCharacters : undefined });
  if (planned) planned.state.expectedInputId = localId;
  return { instructions: planned?.instructions ?? instructions, localId, intentInput: { ...input, resultId: saved.result.resultId,
    ...(userInstructions ? { instructions: userInstructions } : {}),
    ...(planned ? { scmAnalysis: planned.state } : {}),
    expectedRevision: saved.result.revision, outputs: ['walkthrough'],
    reviewNarration: { ...narration, phase: 'writing', reviewFindingCitations },
  } };
}
