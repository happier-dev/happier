import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { AGENT_TURN_OUTPUT_LIMIT } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { REVIEW_SCM_SCOPE_INPUT_KEY } from '@happier-dev/protocol/reviews/reviewStart';
import { readSavedReviewDocument } from './savedReviewDocument';
import { SCM_PULL_REQUEST_REVIEW_SCOPE_INPUT_KEY } from '@happier-dev/protocol/reviews/scmPullRequestScope';
import { REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm/comparison';
import { ReviewFindingsV2Schema } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import { ReviewModelOutputV1Schema } from '@happier-dev/protocol/reviews/reviewModelOutputV1';
import { ScmDiffSummaryModelOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import type { ScmDiffSummaryReviewProvenance } from '@happier-dev/protocol';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

import type { ExecutionRunIntentProfile } from '../ExecutionRunIntentProfile';
import { buildReviewRepairGuidanceBlock, buildStandardReviewPrompt } from '../../../reviews/prompt/buildStandardReviewPrompt';
import { normalizeStrictJsonReviewOutput } from '../../../reviews/normalize/normalizeStrictJsonReviewOutput';
import { buildMissingResultPrompt } from '../shared/invalidResultOutput';
import { createStructuredSidechainTextProjection, stripTrailingJsonObjectFromText } from '../shared/stripTrailingJsonObjectFromText';
import { resolveReviewScmScope } from '../../../reviews/scope/resolve';
import { readCapturedScmComparison } from '@/scm/comparisons/captureScmComparison';
import { ScmDiffSummaryProfile } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/ScmDiffSummaryProfile';
import { readInitialScmDiffSummaryInputId } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/publishSavedScmDiffSummaryTurn';
import { readScmDiffSummaryIntent } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/readScmDiffSummaryIntent';
import { prepareSavedReviewWalkthroughInput, readReviewNarration } from './reviewWalkthroughTurn';
import { scmDiffSummaryResultStore } from '../../tasks/scmDiffSummary/results/resultStore';
import { readRetainedReviewFindings } from '../../../reviews/normalize/readRetainedReviewFindings';
import { presentScmDiffSummaryModelContext } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/presentScmDiffSummaryModelContext';
import { readExecutionRunErrorCode } from '@/agent/runtime/bridges/executionRun/errors';
import { bindScmExecutionRunProfileAccountScope } from '@/agent/runtime/bridges/executionRun/profileStart';
import { buildNativeReviewOutputSchema } from '../../../reviews/normalize/nativeReviewOutputSchema';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';

function requestsWalkthrough(input: unknown) {
  const outputs = readScmDiffSummaryIntent(input).outputs;
  return Array.isArray(outputs) && outputs.includes('walkthrough');
}

function readIntentInputRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

const REVIEW_OUTPUT_KEYS = [
  ...Object.keys(ReviewModelOutputV1Schema.shape),
  'status', 'answerMarkdown', 'updatedFindings', 'proposedComments', 'limits', '$schema',
  ...Object.keys(ScmDiffSummaryModelOutputSchema.shape),
];

export const ReviewProfile: ExecutionRunIntentProfile = bindScmExecutionRunProfileAccountScope({
  intent: 'review',
  supportsDetached: true,
  transcriptMaterialization: 'full',
  emitFinalSidechainMessageWhenStreamed: true,
  buildNativeOutputSchema: ({ intentInput }) => readReviewNarration(intentInput)
    ? undefined : buildNativeReviewOutputSchema(intentInput),
  prepareStartParams: async ({ request, cwd, sessionId, contextWindowTokens, preparedReviewScmScope,
    resolveReviewScmScope: resolveScope = resolveReviewScmScope }) => {
    const existing = readIntentInputRecord(request.intentInput);
    if (readSavedReviewDocument(existing) !== undefined) return { intentInput: existing };
    delete existing.scmContextWindowTokens;
    delete existing.scmMaxInputUnicodeCharacters;
    delete existing.scmAnalysisPrompt;
    delete existing.reviewNarration;
    delete existing.comparison;
    delete existing.metadata;
    delete existing.resultGenerator;
    delete existing.resultBaseRevision;
    // The comparison identity is the sole caller selector; reread its machine evidence.
    let captured = typeof existing.comparisonId === 'string'
      ? await readCapturedScmComparison({ cwd, comparisonId: existing.comparisonId, ...(sessionId ? { sessionId } : {}) }) : null;
    let scmReviewScope = preparedReviewScmScope;
    if (scmReviewScope && captured) {
      // The prepared round owns path selection; the Run observes its checkout at launch.
      const { checkout } = await resolveScope({ cwd,
        intentInput: { comparisonId: captured.comparison.id, comparison: captured.comparison,
          selectedPaths: scmReviewScope.selectedPaths } });
      scmReviewScope = { ...scmReviewScope, checkout };
    }
    scmReviewScope ??= await resolveScope({ cwd,
      intentInput: { ...existing, ...(captured ? { comparison: captured.comparison } : {}) } });
    if (!captured && scmReviewScope.comparison) {
      captured = await readCapturedScmComparison({ cwd, comparisonId: scmReviewScope.comparison.id, ...(sessionId ? { sessionId } : {}) });
    }
    const diagnostic = scmReviewScope.diagnostics[0];
    if (scmReviewScope.status === 'unsupported'
      && (existing.comparisonId !== undefined || existing[SCM_PULL_REQUEST_REVIEW_SCOPE_INPUT_KEY] !== undefined
        || existing.selectedPaths !== undefined || existing.selectedFiles !== undefined
        || (existing.scope !== 'repository' && existing.changeType === 'committed' && diagnostic?.code === 'scm_status_unavailable'))) {
      throw Object.assign(new Error(diagnostic?.message ?? 'The selected review scope is unavailable.'), {
        code: diagnostic?.code ?? 'scm_status_unavailable',
      });
    }
    const selectedPaths = new Set(scmReviewScope.selectedPaths);
    const comparison = captured ? { ...captured.comparison, inventory: { ...captured.comparison.inventory,
      files: captured.comparison.inventory.files.filter(file => selectedPaths.has(file.path)) } } : undefined;
    if (requestsWalkthrough(existing) && !captured) throw new Error('Review narration requires a captured comparison');
    const analysis = requestsWalkthrough(existing) && captured ? await ScmDiffSummaryProfile.prepareStartParams!({ cwd, sessionId,
      contextWindowTokens, capturedScmComparison: captured,
      request: { ...request, intent: 'scm_diff_summary', intentInput: {
        cwd, source: captured.comparison.source, comparisonId: captured.comparison.id, outputs: ['walkthrough'],
      } } }) : null;
    return {
      intentInput: {
        ...existing,
        ...(captured ? { comparisonId: captured.comparison.id,
          metadata: captured.metadata, cwd, source: captured.comparison.source } : {}),
        ...(analysis ? readScmDiffSummaryIntent(analysis.intentInput) : {}),
        ...(comparison ? { comparison } : {}),
        ...(contextWindowTokens ? { scmContextWindowTokens: contextWindowTokens } : {}),
        [REVIEW_SCM_SCOPE_INPUT_KEY]: scmReviewScope,
      },
    };
  },
  finalizeStartParams: async ({ request, maxInputUnicodeCharacters, resolveMaxInputUnicodeCharacters }) => {
    if (!requestsWalkthrough(request.intentInput)) return undefined;
    maxInputUnicodeCharacters ??= await resolveMaxInputUnicodeCharacters?.();
    const { scmAnalysisPrompt: _preparedPrompt, scmAnalysis: _earlyAnalysis,
      scmMaxInputUnicodeCharacters: _oldCapacity, ...input } = readIntentInputRecord(request.intentInput);
    return { instructions: request.instructions, intentInput: { ...input,
      ...(maxInputUnicodeCharacters !== undefined ? { scmMaxInputUnicodeCharacters: maxInputUnicodeCharacters } : {}) } };
  },
  buildPrompt: (params) => {
    if (readReviewNarration(params.intentInput)) return params.instructions;
    const prompt = buildStandardReviewPrompt({ instructions: params.instructions, intentInput: params.intentInput });
    const comparison = ScmComparisonSchema.safeParse(readScmDiffSummaryIntent(params.intentInput).comparison);
    return comparison.success ? `${prompt}\n\nReview only this captured comparison, including its explicit unavailable evidence.\n${JSON.stringify(presentScmDiffSummaryModelContext(comparison.data, comparison.data))}` : prompt;
  },
  onStarted: (params) => requestsWalkthrough(params.start.intentInput) ? ScmDiffSummaryProfile.onStarted!(params) : null,
  onBeforeRetainedInput: (params) => requestsWalkthrough(params.start.intentInput)
    ? ScmDiffSummaryProfile.onBeforeRetainedInput!(params) : Promise.resolve(),
  buildInitialInputContext: (params) => {
    const narration = readReviewNarration(params.start.intentInput);
    if (!narration) return ReviewProfile.buildPrompt({ ...params.start, instructions: '' });
    return ScmDiffSummaryProfile.buildInitialInputContext!(params);
  },
  onTurnComplete: async (params) => {
    if (readReviewNarration(params.start.intentInput)) return ScmDiffSummaryProfile.onTurnComplete!(params);
    const completed = normalizeStrictJsonReviewOutput({ ...params.start, rawText: params.rawText, finishedAtMs: params.finishedAtMs });
    if (!requestsWalkthrough(params.start.intentInput)) return completed;
    const findings = completed.structuredMeta?.kind === 'review_findings.v2'
      ? ReviewFindingsV2Schema.safeParse(completed.structuredMeta.payload) : null;
    const input = readScmDiffSummaryIntent(params.start.intentInput);
    const comparison = ScmComparisonSchema.parse(input.comparison);
    // Findings consumed the initial admitted input, not a walkthrough publication.
    if (typeof input.resultId === 'string') {
      for (const inputId of params.inputIds?.length ? params.inputIds : [readInitialScmDiffSummaryInputId(params.start)]) {
        await scmDiffSummaryResultStore.abandonInput({ cwd: comparison.repository.rootPath,
          ...(params.start.sessionId ? { sessionId: params.start.sessionId } : {}), resultId: input.resultId, inputId });
      }
    }
    const reviewRound = ReviewRoundBindingV1Schema.safeParse(input.reviewRound);
    const provenance = { reviewedRuns: [{ runId: params.start.runId, callId: params.start.callId,
      ...(reviewRound.success ? { reviewRound: reviewRound.data } : {}),
      backendId: params.start.backendId, status: completed.status, hasOutput: findings?.success === true,
      reviewOutcome: findings?.success ? findings.data.reviewOutcome ?? 'complete' : 'unavailable', comparisonId: comparison.id }],
      narrationMode: 'continued_review', comparisonFreshness: 'unchanged' } satisfies ScmDiffSummaryReviewProvenance;
    try {
      const nextInput = await prepareSavedReviewWalkthroughInput({ ...params.start, intentInput: {
        ...input, reviewNarration: {
          reviewFindings: findings?.success ? [findings.data] : [],
          reviewStatus: completed.status,
        },
      } }, provenance, 'Use the latest published findings and review provenance supplied by the host input context.');
      return { ...completed, nextInput, toolResultMeta: { ...completed.toolResultMeta,
        reviewNarration: { phase: 'writing', resultId: nextInput.intentInput.resultId,
          runId: params.start.runId, ...provenance } } };
    } catch (error) {
      const failure = normalizeActionExecutorThrownError(error, 'review.narration.prepare');
      const message = redactTranscriptSecrets(failure.error);
      await ScmDiffSummaryProfile.onTerminal!({ start: params.start, status: 'failed', finishedAtMs: params.finishedAtMs,
        diagnostic: { code: readExecutionRunErrorCode(error) ?? 'SUMMARY_FAILED',
          message } });
      return { ...completed, toolResultMeta: { ...completed.toolResultMeta,
        reviewNarration: { phase: 'failed', ...failure,
          error: message,
          resultId: input.resultId, runId: params.start.runId, ...provenance } } };
    }
  },
  onTurnFailed: (params) => requestsWalkthrough(params.start.intentInput) ? ScmDiffSummaryProfile.onTurnFailed!(params) : null,
  onTerminal: (params) => {
    if (requestsWalkthrough(params.start.intentInput)) {
      return params.status === 'timeout' ? null : ScmDiffSummaryProfile.onTerminal!(params);
    }
    if (params.start.runClass !== 'bounded' || params.structuredMeta) return null;
    const rawText = params.rawText?.trim();
    if (!rawText) return null;

    let candidate = rawText;
    if (rawText.startsWith('{"findings":[')) {
      // The reviewer can leave its findings array open, with each entry already complete.
      const summary = params.status === 'cancelled' ? 'Cancelled' : params.diagnostic?.message ?? 'Review ended early';
      const closed = rawText + '],"reviewOutcome":"partial","summary":' + JSON.stringify(summary) + '}';
      try {
        JSON.parse(closed);
        candidate = closed;
      } catch {
        // A whole document can still be read by the normalizer.
      }
    }
    const normalized = normalizeStrictJsonReviewOutput({ ...params.start, rawText: candidate, finishedAtMs: params.finishedAtMs });
    const meta = normalized.structuredMeta;
    if (meta?.kind !== 'review_findings.v2' || !isRecord(meta.payload) || !Array.isArray(meta.payload.findings)
      || meta.payload.findings.length === 0 || !isRecord(normalized.toolResultOutput)) return null;
    const { error: _documentError, ...output } = normalized.toolResultOutput;
    if (params.status === 'failed' && params.diagnostic?.code === AGENT_TURN_OUTPUT_LIMIT && normalized.status === 'succeeded') {
      return {
        status: 'succeeded',
        structuredMeta: { ...meta, payload: { ...meta.payload, reviewOutcome: 'partial' } },
        toolResultOutput: { ...output, reviewOutcome: 'partial', backendTarget: params.start.backendTarget },
      };
    }
    return {
      structuredMeta: meta,
      toolResultOutput: { ...output, status: params.status, backendTarget: params.start.backendTarget },
    };
  },
  createSidechainStreamText: () => createStructuredSidechainTextProjection(REVIEW_OUTPUT_KEYS),
  computeSidechainStreamText: ({ fullText }) => stripTrailingJsonObjectFromText(fullText, REVIEW_OUTPUT_KEYS),
  buildInvalidOutputRepairPrompt: ({ start, rawText }) => buildMissingResultPrompt(buildReviewRepairGuidanceBlock(start.intentInput), rawText),
  listAvailableActionIds: ({ structuredMeta, start }) => {
    const findings = readRetainedReviewFindings({ ...start, structuredMeta: structuredMeta ?? undefined });
    if (!findings) return [];
    const input = readScmDiffSummaryIntent(start.intentInput);
    return [
      'review.triage',
      ...(start.retentionPolicy === 'resumable' && !readReviewNarration(start.intentInput) ? ['review.follow_up'] : []),
      ...(ReviewRoundBindingV1Schema.safeParse(input.reviewRound).success ? [REVIEW_NEW_ROUND_ACTION_ID_V1] : []),
      ...(typeof input.comparisonId === 'string' ? ['review.walkthrough'] : []),
      ...(typeof input.resultId === 'string' ? ['review.explain_findings'] : []),
    ];
  },
  onBoundedComplete: ({ start, rawText, finishedAtMs }) =>
    normalizeStrictJsonReviewOutput({
      runId: start.runId,
      callId: start.callId,
      sidechainId: start.sidechainId,
      backendId: start.backendId,
      backendTarget: start.backendTarget,
      retentionPolicy: start.retentionPolicy,
      startedAtMs: start.startedAtMs,
      finishedAtMs,
      rawText,
      intentInput: start.intentInput,
    }),
  // review.triage (a ReviewComment transition) and review.follow_up (a resumed run) are handled by
  // the execution-run runtime; the review's result is never rewritten by an action.
});
