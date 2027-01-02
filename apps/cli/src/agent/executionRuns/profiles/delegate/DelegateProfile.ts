import { z } from 'zod/mini';

import { DelegateOutputV1Schema } from '@happier-dev/protocol/messages/structured/delegateOutputV1';
import { SessionUpdatePostInputV1Schema, workerDeliverableResultMaxLengthV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { BackendTargetRefV1 } from '@happier-dev/protocol';
import { buildExecutionRunResultContractPrompt, decodeExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';

import type {
  ExecutionRunIntentProfile,
  ExecutionRunProfileBoundedCompleteParams,
  ExecutionRunProfileBoundedCompleteResult,
  ExecutionRunProfileStartParams,
  ExecutionRunStructuredMeta,
  ExecutionRunStructuredOutputRecovery,
} from '../ExecutionRunIntentProfile';
import { redactTranscriptSecrets, redactTranscriptSecretsExcept } from '@/api/session/client/transport/transcriptSecretRedaction';
import { describeInvalidProfileResult, describeUnreadableAnswer } from '../shared/invalidResultOutput';
import { redactExecutionRunResultValue } from '../shared/redactExecutionRunResultValue';
import { parseTrailingJsonObject } from '../shared/parseTrailingJsonObject';
import { deriveLooseDelegateDeliverables } from '../shared/deriveLooseDelegateDeliverables';
import { stripTrailingJsonObjectFromText } from '../shared/stripTrailingJsonObjectFromText';

const DELEGATE_SUMMARY_MAX_LENGTH = 20_000;

/** Delegate output is Agent prose except each deliverable's id, which its readers reference. */
function redactDelegateProse<D extends Readonly<{ id: string }>>(output: Readonly<{ summary: string; deliverables: readonly D[] }>) {
  return {
    summary: redactTranscriptSecrets(output.summary),
    deliverables: output.deliverables.map(deliverable => redactTranscriptSecretsExcept(deliverable, ['id'])),
  };
}

function buildDelegateGuidanceBlock(hasSession: boolean): string {
  return [
    'Return your answer. Include any deliverables from the task.',
    '',
    'A plain answer is fine. To return a structured report, use this form:',
    '- End your response with a single JSON object (no markdown fences).',
    '- The JSON must be the last thing in the output.',
    '- When using this form, put your complete answer in the JSON object. Longer text goes in `details`, at most 20,000 characters each.',
    '',
    'JSON schema (required keys):',
    '{',
    '  "summary": "string",',
    '  "deliverables": [{ "id": "string", "title": "string", "details": "string (optional)" }]',
    '}',
    'When available, add evidence references in an optional `evidence` array: check_outcome (name, outcome passed/failed/skipped), pull_request (url), screenshot (artifactId), or preview_url (url). Add optional `deviations` and `nextStep` strings. Do not include evidence bodies.',
    ...(hasSession ? ['List returned files as workspace_file evidence with a relative path, an optional title and checks (name, outcome) for what you really tested on it.'] : []),
  ].join('\n');
}

function normalizeDelegateBoundedCompletion(params: Readonly<{
  runId: string;
  callId: string;
  sidechainId: string;
  backendId: string;
  backendTarget: BackendTargetRefV1;
  startedAtMs: number;
  finishedAtMs: number;
  rawText: string;
  sessionId: string | null;
  structuredOutputRecovery?: ExecutionRunStructuredOutputRecovery;
}>): ExecutionRunProfileBoundedCompleteResult {
  const clampString = (value: string, maxLength: number): string => {
    if (value.length <= maxLength) return value;
    return value.slice(0, maxLength);
  };

  const deriveSingleDeliverableFallback = (text: string): { summary: string; deliverables: { id: string; title: string }[] } | null => {
    const firstLine = String(text ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    if (!firstLine) return null;

    const title = clampString(firstLine, 400);
    return {
      summary: clampString(firstLine, DELEGATE_SUMMARY_MAX_LENGTH),
      deliverables: [{ id: 'd1', title }],
    };
  };

  const trimmed = params.rawText.trim();
  const parsedJson: unknown = parseTrailingJsonObject(trimmed);
  const ModelOutputSchema = z.looseObject({
    summary: z.string().check(z.minLength(1)),
    deliverables: z.array(z.looseObject({
      id: z.string().check(z.minLength(1)),
      title: z.string().check(z.minLength(1)),
      details: z.optional(z.string()),
    })),
  });
  const parsedModel = ModelOutputSchema.safeParse(parsedJson);
  const runRef = {
    runId: params.runId,
    callId: params.callId,
    backendId: params.backendId,
    backendTarget: params.backendTarget,
  };
  const delegateRecovery = params.structuredOutputRecovery?.delegate;
  const recoveredModel = parsedModel.success ? parsedModel.data
    : delegateRecovery === 'loose-deliverables' || delegateRecovery === 'loose-deliverables-with-single-fallback'
      ? deriveLooseDelegateDeliverables(trimmed)
        ?? (delegateRecovery === 'loose-deliverables-with-single-fallback' ? deriveSingleDeliverableFallback(trimmed) : null)
      : null;
  const report = parsedModel.success ? parsedModel.data : null;
  const prose = recoveredModel ? redactDelegateProse(recoveredModel) : null;
  const evidence = redactTranscriptSecrets(report?.evidence);
  const unkeptFiles: { id: string; title: string; details: string }[] = [];
  const deliverables = Array.isArray(evidence) ? evidence.flatMap((item: unknown, index) => {
    if (!item || typeof item !== 'object' || !('kind' in item)
      || (item.kind !== 'workspace_file' && item.kind !== 'pull_request' && item.kind !== 'source_item')) return [item];
    const { notKept: _suppliedFailure, ...reference } = item as Record<string, unknown>;
    if (item.kind !== 'workspace_file') return [reference];
    // The host binds a path to this Run's Session. A detached Run has none, so its file stays a line of the answer.
    const { sessionId: _suppliedSession, ...file } = reference;
    if (params.sessionId) return [{ ...file, sessionId: params.sessionId }];
    if (typeof file.path === 'string' && file.path) {
      unkeptFiles.push({ id: `file-${index + 1}`, title: file.path.slice(0, 400), details: 'Not kept; it is still on that computer' });
    }
    return [];
  }) : evidence;
  // Validate annotations first so the nested summary can use the remaining report budget.
  const workerReport = prose && report && (report.evidence !== undefined || report.deviations !== undefined || report.nextStep !== undefined)
    ? SessionUpdatePostInputV1Schema.safeParse({
        summary: '',
        deliverables,
        deviations: redactTranscriptSecrets(report.deviations),
        nextStep: redactTranscriptSecrets(report.nextStep),
      }) : null;
  const parsedReport = prose && DelegateOutputV1Schema.safeParse({
    runRef,
    ...prose,
    ...(unkeptFiles.length ? { deliverables: [...prose.deliverables, ...unkeptFiles].slice(0, 200) } : {}),
    ...(workerReport?.success ? { workerReport: {
      ...workerReport.data,
      summary: prose.summary.slice(0, workerDeliverableResultMaxLengthV1(workerReport.data.deliverables, workerReport.data)),
    } } : {}),
    generatedAtMs: params.finishedAtMs,
  });
  const plainAnswer = parsedReport ? '' : redactTranscriptSecrets(trimmed);
  const parsed = parsedReport ?? (plainAnswer ? DelegateOutputV1Schema.safeParse({
    runRef,
    summary: plainAnswer.slice(0, DELEGATE_SUMMARY_MAX_LENGTH),
    deliverables: [],
    generatedAtMs: params.finishedAtMs,
  }) : null);
  if (!parsed || !parsed.success) {
    const summary = describeUnreadableAnswer('delegate', trimmed);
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
        intent: 'delegate',
        startedAtMs: params.startedAtMs,
        finishedAtMs: params.finishedAtMs,
        error: { code: 'invalid_output' },
      },
    };
  }
  const payload = parsed.data;

  const summary = payload.summary || 'Delegation completed.';
  const structuredMeta: ExecutionRunStructuredMeta = { kind: 'delegate_output.v1', payload };

  const deliverablesDigest = payload.deliverables.slice(0, 20).map((d) => ({
    id: d.id,
    title: d.title,
    ...(d.details ? { details: d.details.slice(0, 500) } : {}),
  }));

  return {
    status: 'succeeded',
    summary,
    toolResultOutput: {
      status: 'succeeded',
      summary,
      ...(plainAnswer.length > DELEGATE_SUMMARY_MAX_LENGTH ? { truncated: true } : {}),
      runId: params.runId,
      callId: params.callId,
      sidechainId: params.sidechainId,
      backendId: params.backendId,
      intent: 'delegate',
      startedAtMs: params.startedAtMs,
      finishedAtMs: params.finishedAtMs,
      deliverablesDigest,
    },
    toolResultMeta: { happier: structuredMeta },
    structuredMeta,
  };
}

function buildDelegatePrompt(
  instructions: string,
  sessionId: string | null,
  resultContract?: ExecutionRunProfileStartParams['resultContract'],
): string {
  const guidance = resultContract
    ? buildExecutionRunResultContractPrompt(resultContract)
    : buildDelegateGuidanceBlock(sessionId !== null);
  return guidance ? `${instructions}\n\n${guidance}` : instructions;
}

function completeDeclaredDelegateTurn({ start, rawText }: ExecutionRunProfileBoundedCompleteParams): ExecutionRunProfileBoundedCompleteResult {
  const contract = start.resultContract;
  const result = decodeExecutionRunProfileResult(rawText, contract);
  if (!result.ok) {
    const { message, ...error } = describeInvalidProfileResult(result, 'Delegate output did not match the required result contract');
    return {
      status: 'failed',
      summary: message,
      toolResultOutput: { status: 'failed', backendId: start.backendId, error },
    };
  }
  const value = redactExecutionRunResultValue(result.value, contract);
  return {
    status: 'succeeded',
    summary: typeof value === 'string' ? value : JSON.stringify(value),
    toolResultOutput: value,
  };
}

function completeDelegateTurn(params: ExecutionRunProfileBoundedCompleteParams): ExecutionRunProfileBoundedCompleteResult {
  const { start, rawText, finishedAtMs, structuredOutputRecovery } = params;
  if (start.resultContract && (start.resultContract.kind !== 'text' || rawText.trim())) {
    return completeDeclaredDelegateTurn(params);
  }
  return normalizeDelegateBoundedCompletion({
    runId: start.runId,
    callId: start.callId,
    sidechainId: start.sidechainId,
    backendId: start.backendId,
    backendTarget: start.backendTarget,
    startedAtMs: start.startedAtMs,
    finishedAtMs,
    rawText,
    sessionId: start.sessionId,
    structuredOutputRecovery,
  });
}

export const DelegateProfile: ExecutionRunIntentProfile = {
  intent: 'delegate',
  transcriptMaterialization: 'full',
  permitsBoundedFollowUp: ({ resultContract }) => resultContract === undefined,
  buildPrompt: ({ instructions, sessionId, resultContract }) => buildDelegatePrompt(instructions, sessionId, resultContract),
  buildFollowUpPrompt: (message, { sessionId }) => buildDelegatePrompt(message, sessionId),
  computeSidechainStreamText: ({ fullText }) => stripTrailingJsonObjectFromText(fullText),
  buildInvalidOutputRepairPrompt: ({ start, rawText }) => {
    const guidance = buildExecutionRunResultContractPrompt(start.resultContract) ?? buildDelegateGuidanceBlock(start.sessionId !== null);
    return [
      'If the task is unfinished, finish it first with the tools you may use.',
      guidance,
      ...(rawText ? ['', 'Previous answer:', rawText] : []),
    ].join('\n');
  },
  onBoundedComplete: completeDelegateTurn,
  onTurnComplete: completeDelegateTurn,
};
