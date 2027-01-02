import type { BackendTargetRefV1, ExecutionRunRetentionPolicy, ReviewFinding } from '@happier-dev/protocol';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { hasOwn, isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { ReviewAssumptionSchema } from '@happier-dev/protocol/reviews/ReviewAssumption';
import { ReviewFindingSchema, ReviewFindingTestEvidenceV1Schema } from '@happier-dev/protocol/reviews/ReviewFinding';
import { ReviewQuestionSchema } from '@happier-dev/protocol/reviews/ReviewQuestion';
import { ReviewQualityV1Schema } from '@happier-dev/protocol/reviews/reviewPublicationEvidence';
import { ReviewTryItModelReportV1Schema } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { ReviewCommentProposalsV1Schema } from '@happier-dev/protocol/reviews/comments/proposals';
import { ReviewFindingsV2Schema } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import { firstMarkdownProse } from '@happier-dev/protocol/messages/markdownPlainText';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm/comparison';

import type {
  ExecutionRunProfileBoundedCompleteResult,
  ExecutionRunStructuredMeta,
} from '../../executionRuns/profiles/ExecutionRunIntentProfile';
import { ReviewFollowUpIntentInputSchema } from '../followUp/reviewFollowUpIntentInput';
import { decodeNativeOutputOptionalNulls } from '../../executionRuns/profiles/shared/nativeOutputSchema';
import { describeUnreadableAnswer } from '../../executionRuns/profiles/shared/invalidResultOutput';
import { parseInterruptedObjectArrayPrefix, parseTrailingJsonObject } from '../../executionRuns/profiles/shared/parseTrailingJsonObject';
import { createReviewScopeAttribution } from './scopeAttribution';
import { redactTranscriptSecrets, redactTranscriptSecretsExcept } from '@/api/session/client/transport/transcriptSecretRedaction';

function decodeReviewModelValue(value: unknown, schema: z.core.$ZodType) {
  // Retained Review output includes opaque extension fields outside the native prompt contract.
  const portable = zodSchemaToJsonSchemaObject(schema, { target: 'draft-7', unrepresentable: 'any' });
  return decodeNativeOutputOptionalNulls(value, portable);
}

export function normalizeReviewTryItModelReport(value: unknown) {
  const report = decodeReviewModelValue(value, ReviewTryItModelReportV1Schema);
  // A field that isn't asked for must not cost the whole report; an unknown verdict still refuses it.
  const read = answerReader(ReviewTryItModelReportV1Schema).safeParse(report);
  if (!read.success || !isRecord(report) || !Array.isArray(report.scenarios)) return read;
  // Testers also write what they left out beside the scenario it belongs to.
  const beside = report.scenarios.flatMap(scenario => isRecord(scenario) && Array.isArray(scenario.notCovered) ? scenario.notCovered : [])
    .filter((left): left is string => typeof left === 'string' && left.trim().length > 0);
  return beside.length === 0 ? read : { ...read, data: { ...read.data, notCovered: [...new Set([...read.data.notCovered, ...beside])] } };
}

/**
 * A validated model finding is Agent content except the references its readers resolve against the
 * comparison and the comment owner: identity, classification, file path, lines and confidence.
 */
function parseModelFinding(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ReviewFindingSchema.safeParse(value);
  // Persisted references are attached only by the host ReviewComment owner.
  const { comment: _modelComment, scopeAttribution: _modelScopeAttribution, tryItStep: _modelTryItStep, ...finding } = value as Record<string, unknown>;
  // Models use an empty patch to report that no replacement was proposed.
  if (finding.patch === '') delete finding.patch;
  // Replacement code without diff markers would be drawn as the reviewed code itself.
  else if (typeof finding.patch === 'string' && !/^(?:@@ |[+-])/m.test(finding.patch)) {
    const fence = '`'.repeat(Math.max(3, ...Array.from(finding.patch.matchAll(/`+/g), run => run[0].length + 1)));
    finding.suggestion = [finding.suggestion, `${fence}\n${finding.patch.replace(/\n$/, '')}\n${fence}`].filter(Boolean).join('\n\n');
    delete finding.patch;
  }
  const decoded = decodeReviewModelValue(finding, ReviewFindingSchema);
  if (isRecord(decoded) && decoded.test !== undefined && !ReviewFindingTestEvidenceV1Schema.safeParse(decoded.test).success) {
    delete decoded.test;
  }
  const parsed = ReviewFindingSchema.safeParse(decoded);
  return parsed.success ? { ...parsed, data: redactTranscriptSecretsExcept(parsed.data,
    ['id', 'severity', 'category', 'filePath', 'startLine', 'endLine', 'confidence', 'earlierFindingId']) } : parsed;
}

/** Questions and assumptions are prose that names findings by id. */
function redactModelNote<T extends Readonly<{ id: string; findingIds?: readonly string[]; status?: string }>>(note: T): T {
  return redactTranscriptSecretsExcept(note, ['id', 'findingIds', 'status']);
}

function readAdmittedReviewComparison(input: Record<string, unknown>) {
  const comparison = ScmComparisonSchema.safeParse(input.comparison);
  return comparison.success && comparison.data.id === input.comparisonId ? comparison.data : undefined;
}

const ReviewFindingsContentV2Schema = z.extend(z.omit(ReviewFindingsV2Schema, { runRef: true }), {
  reviewOutcome: z.nonoptional(ReviewFindingsV2Schema.shape.reviewOutcome),
});
export type ReviewFindingsContentV2 = z.infer<typeof ReviewFindingsContentV2Schema>;

const ReviewOutputValueEnvelopeSchema = z.strictObject({
  $schema: z.literal('http://json-schema.org/draft-07/schema#'),
  type: z.literal('object'),
  properties: z.record(z.string(), z.unknown()),
  required: z.array(z.string()),
});

export function readReviewOutputRecord(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  if (!hasOwn(value, '$schema')) return value;
  // Some model replies retain the prompt's schema envelope and put the actual Review values in properties.
  const envelope = ReviewOutputValueEnvelopeSchema.safeParse(value);
  return envelope.success ? envelope.data.properties : value;
}

/** Keep fully emitted findings when the reviewer runs out of output. */
export function completeInterruptedReviewOutput(rawText: string, summary: string): string {
  const text = rawText.trim();
  const recovered = parseInterruptedObjectArrayPrefix(text, 'findings');
  if (!isRecord(recovered)) return text;

  return JSON.stringify({
    ...recovered,
    reviewOutcome: recovered.reviewOutcome === 'failed' ? 'failed' : 'partial',
    summary: typeof recovered.summary === 'string' && recovered.summary.trim() ? recovered.summary : summary,
  });
}

/** Normalize actual review content independently of the executing run or Session. */
export function normalizeParsedReviewContent(params: Readonly<{
  value: unknown;
  intentInput?: unknown;
  generatedAtMs: number;
}>): ReviewFindingsContentV2 | null {
  return normalizeReviewContent({ ...params, parsedRecord: readReviewOutputRecord(params.value) });
}

function normalizeReviewContent(params: Readonly<{
  parsedRecord: Record<string, unknown> | null;
  intentInput?: unknown;
  generatedAtMs: number;
}>): ReviewFindingsContentV2 | null {
  const { parsedRecord } = params;
  const summaryRaw = parsedRecord?.summary;
  const overviewMarkdownRaw = parsedRecord?.overviewMarkdown;
  const findingsRaw = parsedRecord?.findings;
  const questionsRaw = parsedRecord?.questions;
  const assumptionsRaw = parsedRecord?.assumptions;
  const proposedCommentsRaw = parsedRecord?.proposedComments;
  const input = params.intentInput && typeof params.intentInput === 'object' && !Array.isArray(params.intentInput)
    ? params.intentInput as Record<string, unknown> : {};
  const admittedComparison = readAdmittedReviewComparison(input);
  const scopeAttribution = createReviewScopeAttribution(admittedComparison);

  if (!parsedRecord || typeof summaryRaw !== 'string' || summaryRaw.trim().length === 0 || !Array.isArray(findingsRaw)) {
    return null;
  }

  const findings: ReviewFinding[] = [];
  for (const item of findingsRaw) {
    const parsedFinding = parseModelFinding(item);
    if (!parsedFinding.success) {
      return null;
    }
    findings.push({ ...parsedFinding.data, scopeAttribution: scopeAttribution(parsedFinding.data) });
  }

  const questions = Array.isArray(questionsRaw)
    ? questionsRaw.flatMap((item) => {
      const parsedQuestion = ReviewQuestionSchema.safeParse(decodeReviewModelValue(item, ReviewQuestionSchema));
      return parsedQuestion.success ? [redactModelNote(parsedQuestion.data)] : [];
    })
    : [];
  const assumptions = Array.isArray(assumptionsRaw)
    ? assumptionsRaw.flatMap((item) => {
      const parsedAssumption = ReviewAssumptionSchema.safeParse(decodeReviewModelValue(item, ReviewAssumptionSchema));
      return parsedAssumption.success ? [redactModelNote(parsedAssumption.data)] : [];
    })
    : [];
  const proposedComments = typeof proposedCommentsRaw === 'undefined'
    ? undefined
    : ReviewCommentProposalsV1Schema.safeParse(proposedCommentsRaw);
  if (proposedComments && !proposedComments.success) {
    return null;
  }

  const comparison = input.comparison && typeof input.comparison === 'object'
    ? input.comparison as Record<string, unknown> : {};
  const inventory = comparison.inventory && typeof comparison.inventory === 'object'
    ? comparison.inventory as Record<string, unknown> : {};
  const limits = parsedRecord.limits && typeof parsedRecord.limits === 'object'
    ? parsedRecord.limits as Record<string, unknown> : {};
  // A findings array reports findings, not whether inspection succeeded.
  const reviewOutcome = parsedRecord.status === 'failed' || parsedRecord.reviewOutcome === 'failed' ? 'failed'
    : parsedRecord.status === 'partial' || parsedRecord.reviewOutcome !== 'complete' || limits.findingsTruncated === true
      || (inventory.state !== undefined && inventory.state !== 'complete') ? 'partial' : 'complete';
  const { triage: _triage, publication: _publication, commentIds: _commentIds,
    materialization: _materialization, materializationFailures: _materializationFailures,
    perEngineOutcome: _perEngineOutcome, reviewedFingerprint: _reviewedFingerprint,
    engineId: _engineId, runRef: _runRef, updatedFindings: _updatedFindings, fileCount: _fileCount,
    quality: rawQuality, ...modelContent } = parsedRecord;
  const quality = ReviewQualityV1Schema.safeParse(rawQuality);
  const fileCount = admittedComparison?.inventory.files.length;
  const content = ReviewFindingsContentV2Schema.safeParse({
    // Remaining model fields are Agent prose; the host-owned fields below replace any model copy.
    ...redactTranscriptSecrets(modelContent),
    reviewOutcome,
    ...(quality.success ? { quality: redactTranscriptSecrets(quality.data) } : {}),
    ...(fileCount !== undefined ? { fileCount } : {}),
    // The comparison binding is captured by the host, never by model JSON.
    comparisonId: params.intentInput && typeof params.intentInput === 'object'
      && 'comparisonId' in params.intentInput && typeof params.intentInput.comparisonId === 'string'
      ? params.intentInput.comparisonId : undefined,
    summary: redactTranscriptSecrets(summaryRaw),
    overviewMarkdown: redactTranscriptSecrets(typeof overviewMarkdownRaw === 'string' ? overviewMarkdownRaw : summaryRaw),
    findings,
    questions,
    assumptions,
    ...(proposedComments?.success ? { proposedComments: proposedComments.data.map(proposal =>
      redactTranscriptSecretsExcept(proposal, ['findingId', 'anchor', 'severity', 'taxonomyIds'])) } : {}),
    generatedAtMs: params.generatedAtMs,
  });

  return content.success ? content.data : null;
}

export function normalizeStrictJsonReviewOutput(params: Readonly<{
  runId: string;
  callId: string;
  sidechainId: string;
  backendId: string;
  backendTarget: BackendTargetRefV1;
  startedAtMs: number;
  finishedAtMs: number;
  rawText: string;
  intentInput?: unknown;
  retentionPolicy?: ExecutionRunRetentionPolicy;
}>): ExecutionRunProfileBoundedCompleteResult {
  const trimmed = params.rawText.trim();
  const parsedRecord = readReviewOutputRecord(parseTrailingJsonObject(trimmed));
  const followUpIntent = ReviewFollowUpIntentInputSchema.safeParse(params.intentInput);
  if (followUpIntent.success) {
    const answerMarkdownRaw = parsedRecord?.answerMarkdown;
    const updatedFindingsRaw = parsedRecord?.updatedFindings;
    const questionsRaw = parsedRecord?.questions;
    const assumptionsRaw = parsedRecord?.assumptions;
    const input = params.intentInput && typeof params.intentInput === 'object' && !Array.isArray(params.intentInput)
      ? params.intentInput as Record<string, unknown> : {};
    const admittedComparison = readAdmittedReviewComparison(input);
    const scopeAttribution = createReviewScopeAttribution(admittedComparison);
    if (typeof answerMarkdownRaw !== 'string' || answerMarkdownRaw.trim().length === 0) {
      const summary = describeUnreadableAnswer('review', trimmed);
      return {
        status: 'failed',
        summary,
        toolResultOutput: {
          status: 'failed',
          summary,
          runId: params.runId,
          callId: params.callId,
          sidechainId: params.sidechainId,
          backendId: params.backendId,
          intent: 'review',
          startedAtMs: params.startedAtMs,
          finishedAtMs: params.finishedAtMs,
          error: { code: 'invalid_output' },
        },
      };
    }

    const updatedFindings = Array.isArray(updatedFindingsRaw)
      ? updatedFindingsRaw.flatMap((item) => {
        const parsedFinding = parseModelFinding(item);
        return parsedFinding.success ? [{ ...parsedFinding.data, scopeAttribution: scopeAttribution(parsedFinding.data) }] : [];
      })
      : undefined;
    const questions = Array.isArray(questionsRaw)
      ? questionsRaw.flatMap((item) => {
        const parsedQuestion = ReviewQuestionSchema.safeParse(decodeReviewModelValue(item, ReviewQuestionSchema));
        return parsedQuestion.success ? [redactModelNote(parsedQuestion.data)] : [];
      })
      : undefined;
    const assumptions = Array.isArray(assumptionsRaw)
      ? assumptionsRaw.flatMap((item) => {
        const parsedAssumption = ReviewAssumptionSchema.safeParse(decodeReviewModelValue(item, ReviewAssumptionSchema));
        return parsedAssumption.success ? [redactModelNote(parsedAssumption.data)] : [];
      })
      : undefined;

    const answerMarkdown = redactTranscriptSecrets(answerMarkdownRaw);
    const structuredMeta: ExecutionRunStructuredMeta = {
      kind: 'review_follow_up.v1',
      payload: {
        parentRunRef: followUpIntent.data.parentRunRef,
        threadId: followUpIntent.data.threadId,
        ...(followUpIntent.data.findingIds.length > 0 ? { findingIds: followUpIntent.data.findingIds } : {}),
        ...(followUpIntent.data.replyToQuestionId ? { replyToQuestionId: followUpIntent.data.replyToQuestionId } : {}),
        requestMarkdown: followUpIntent.data.messageMarkdown,
        answerMarkdown,
        ...(updatedFindings ? { updatedFindings } : {}),
        ...(questions ? { questions } : {}),
        ...(assumptions ? { assumptions } : {}),
        generatedAtMs: params.finishedAtMs,
      },
    };
    const summary = firstMarkdownProse(answerMarkdown) || 'Review follow-up completed.';
    return {
      status: 'succeeded',
      summary,
      toolResultOutput: {
        status: 'succeeded',
        summary,
        runId: params.runId,
        callId: params.callId,
        sidechainId: params.sidechainId,
        backendId: params.backendId,
        intent: 'review',
        startedAtMs: params.startedAtMs,
        finishedAtMs: params.finishedAtMs,
      },
      toolResultMeta: { happier: structuredMeta },
      structuredMeta,
    };
  }

  const content = normalizeReviewContent({
    parsedRecord, intentInput: params.intentInput, generatedAtMs: params.finishedAtMs,
  });
  if (!content) {
    const summary = describeUnreadableAnswer('review', trimmed);
    return {
      status: 'failed',
      summary,
      toolResultOutput: {
        status: 'failed',
        summary,
        runId: params.runId,
        callId: params.callId,
        sidechainId: params.sidechainId,
        backendId: params.backendId,
        intent: 'review',
        startedAtMs: params.startedAtMs,
        finishedAtMs: params.finishedAtMs,
        error: { code: 'invalid_output' },
      },
    };
  }
  const findingsPayload = {
    ...content,
    runRef: {
      runId: params.runId,
      callId: params.callId,
      backendId: params.backendId,
      backendTarget: params.backendTarget,
      ...(params.retentionPolicy ? { retentionPolicy: params.retentionPolicy } : {}),
    },
  };
  const reviewOutcome = findingsPayload.reviewOutcome;

  const summary = findingsPayload.summary || 'Review completed.';
  const payloadFindings = findingsPayload.findings;
  const digestItems = payloadFindings.slice(0, 20).map((f) => ({
    id: f.id,
    title: f.title,
    severity: f.severity,
    category: f.category,
    ...(f.filePath ? { filePath: f.filePath } : {}),
    ...(typeof f.startLine === 'number' ? { startLine: f.startLine } : {}),
    ...(typeof f.endLine === 'number' ? { endLine: f.endLine } : {}),
  }));

  const structuredMeta: ExecutionRunStructuredMeta = { kind: 'review_findings.v2', payload: findingsPayload };
  const failed = reviewOutcome === 'failed';
  const errorRecord = parsedRecord?.error
    && typeof parsedRecord.error === 'object'
    && !Array.isArray(parsedRecord.error)
      ? parsedRecord.error as Record<string, unknown>
      : null;
  const failureCode = typeof errorRecord?.code === 'string' && errorRecord.code.trim()
    ? errorRecord.code
    : 'review_failed';
  const output = {
    status: failed ? 'failed' : 'succeeded',
    reviewOutcome,
    summary,
    runId: params.runId,
    callId: params.callId,
    sidechainId: params.sidechainId,
    backendId: params.backendId,
    intent: 'review',
    startedAtMs: params.startedAtMs,
    finishedAtMs: params.finishedAtMs,
    findingsDigest: { total: payloadFindings.length, items: digestItems },
    ...(failed ? { error: { code: failureCode } } : {}),
  };

  return {
    status: failed ? 'failed' : 'succeeded',
    summary,
    toolResultOutput: output,
    toolResultMeta: { happier: structuredMeta },
    structuredMeta,
  };
}
