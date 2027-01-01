import { z } from 'zod/mini';

import { PlanOutputChecksV1Schema, PlanOutputTasksV1Schema, PlanOutputV1Schema } from '@happier-dev/protocol/messages/structured/planOutputV1';
import type { BackendTargetRefV1 } from '@happier-dev/protocol';

import type {
  ExecutionRunIntentProfile,
  ExecutionRunProfileBoundedCompleteResult,
  ExecutionRunStructuredMeta,
  ExecutionRunStructuredOutputRecovery,
} from '../ExecutionRunIntentProfile';
import { redactTranscriptSecrets, redactTranscriptSecretsExcept } from '@/api/session/client/transport/transcriptSecretRedaction';
import { buildMissingResultPrompt, describeUnreadableAnswer } from '../shared/invalidResultOutput';
import { parseTrailingJsonObject } from '../shared/parseTrailingJsonObject';
import { deriveLoosePlanSections } from '../shared/deriveLoosePlanSections';
import { stripTrailingJsonObjectFromText } from '../shared/stripTrailingJsonObjectFromText';

function buildPlanGuidanceBlock(): string {
  return [
    'Return a concise implementation plan.',
    'After plan acceptance and before starting a phase, ask the person for every program or key it needs.',
    'For each key, first declare its name in their private Project setup (projects.setup.set with intent.kind set to addVariableNames) so the key reaches the work, including new checkouts, without a commit.',
    'Ask with session_needs_you_raise from a Session in the Project where the work will run. Name the Task or phase in task and the key in projectSecret. Never ask for a key’s value in chat.',
    '',
    'Output requirements (MANDATORY):',
    '- End your response with a single JSON object (no markdown fences).',
    '- The JSON must be the last thing in the output.',
    '',
    'JSON format. Tasks, checks, and recommendedBackendId are optional. Use checks for observable success criteria.',
    'For a Task, add howTested only where it helps: give one concrete action or observation that shows the Task works.',
    'If a Task is about a specific outside issue and its qualified Triage reference is available, copy the exact source, kindId, collisionScope, and entryId into its optional about field.',
    'When a Task has distinct parts, include their names in its optional parts list.',
    '{',
    '  "summary": "string",',
    '  "sections": [{ "title": "string", "items": ["string", "..."] }],',
    '  "risks": ["string", "..."],',
    '  "milestones": [{ "title": "string", "details": "string (optional)" }],',
    '  "tasks": [{ "id": "string", "title": "string", "details": "string (optional)", "howTested": "string (optional)", "parts": ["part name"], "blockedBy": ["earlier task id"], "baseFromTaskId": "blocker id (optional)" }],',
    '  "checks": [{ "name": "string", "measure": "string (optional)" }],',
    '  "recommendedBackendId": "string (optional)"',
    '}',
  ].join('\n');
}

function normalizePlanBoundedCompletion(params: Readonly<{
  runId: string;
  callId: string;
  sidechainId: string;
  backendId: string;
  backendTarget: BackendTargetRefV1;
  startedAtMs: number;
  finishedAtMs: number;
  rawText: string;
  structuredOutputRecovery?: ExecutionRunStructuredOutputRecovery;
}>): ExecutionRunProfileBoundedCompleteResult {
  const trimmed = params.rawText.trim();
  const parsedJson: unknown = parseTrailingJsonObject(trimmed);
  const ModelOutputSchema = z.looseObject({
    summary: z.string().check(z.minLength(1)),
    sections: z.array(z.looseObject({
      title: z.string().check(z.minLength(1)),
      items: z.array(z.string().check(z.minLength(1))),
    })),
    risks: z.optional(z.array(z.string().check(z.minLength(1)))),
    milestones: z.optional(z.array(z.looseObject({
      title: z.string().check(z.minLength(1)),
      details: z.optional(z.string()),
    }))),
    tasks: z.optional(PlanOutputTasksV1Schema),
    checks: z.optional(PlanOutputChecksV1Schema),
    recommendedBackendId: z.optional(z.string()),
  });
  const parsedModel = ModelOutputSchema.safeParse(parsedJson);
  const runRef = {
    runId: params.runId,
    callId: params.callId,
    backendId: params.backendId,
    backendTarget: params.backendTarget,
  };
  const loose = !parsedModel.success && params.structuredOutputRecovery?.plan === 'loose-sections'
    ? redactTranscriptSecrets(deriveLoosePlanSections(trimmed))
    : null;
  const model = parsedModel.success
    ? redactTranscriptSecretsExcept(parsedModel.data, ['recommendedBackendId'])
    : loose;
  const recommendedBackendId = parsedModel.success ? parsedModel.data.recommendedBackendId?.trim() || undefined : undefined;
  const parsed = model && PlanOutputV1Schema.safeParse({
    runRef,
    summary: model.summary,
    sections: model.sections,
    ...('risks' in model ? { risks: model.risks } : {}),
    ...('milestones' in model ? { milestones: model.milestones } : {}),
    ...('tasks' in model ? { tasks: model.tasks } : {}),
    ...('checks' in model ? { checks: model.checks } : {}),
    recommendedBackendId,
    generatedAtMs: params.finishedAtMs,
  });
  if (!parsed || !parsed.success) {
    const summary = describeUnreadableAnswer('plan', trimmed);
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
        intent: 'plan',
        startedAtMs: params.startedAtMs,
        finishedAtMs: params.finishedAtMs,
        error: { code: 'invalid_output' },
      },
    };
  }
  const payload = parsed.data;

  const summary = payload.summary || 'Plan completed.';
  const structuredMeta: ExecutionRunStructuredMeta = { kind: 'plan_output.v1', payload };

  const sectionsDigest = payload.sections.slice(0, 10).map((s) => ({
    title: s.title,
    items: s.items.slice(0, 10),
  }));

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
      intent: 'plan',
      startedAtMs: params.startedAtMs,
      finishedAtMs: params.finishedAtMs,
      sectionsDigest,
    },
    toolResultMeta: { happier: structuredMeta },
    structuredMeta,
  };
}

const buildPlanPrompt = (instructions: string) => `${instructions}\n\n${buildPlanGuidanceBlock()}`;

export const PlanProfile: ExecutionRunIntentProfile = {
  intent: 'plan',
  supportsDetached: true,
  transcriptMaterialization: 'full',
  permitsBoundedFollowUp: ({ resultContract }) => resultContract === undefined,
  buildPrompt: (params) => buildPlanPrompt(params.instructions),
  buildFollowUpPrompt: buildPlanPrompt,
  computeSidechainStreamText: ({ fullText }) => stripTrailingJsonObjectFromText(fullText),
  buildInvalidOutputRepairPrompt: ({ rawText }) => buildMissingResultPrompt(buildPlanGuidanceBlock(), rawText),
  onBoundedComplete: ({ start, rawText, finishedAtMs, structuredOutputRecovery }) =>
    normalizePlanBoundedCompletion({
      runId: start.runId,
      callId: start.callId,
      sidechainId: start.sidechainId,
      backendId: start.backendId,
      backendTarget: start.backendTarget,
      startedAtMs: start.startedAtMs,
      finishedAtMs,
      rawText,
      structuredOutputRecovery,
    }),
};
