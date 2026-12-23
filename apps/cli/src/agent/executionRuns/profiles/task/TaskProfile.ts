import { ExecutionRunTaskIntentInputV1Schema, SessionTitleTaskInputV1Schema, VoiceCleanupTaskInputV1Schema } from '@happier-dev/protocol/execution/runs/startRequest';
import { normalizePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { resolveCodingPromptBehaviorV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';

import type { ExecutionRunIntentProfile } from '../ExecutionRunIntentProfile';
import { buildExecutionRunResultContractPrompt, decodeExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { invalidProfileResultOutput } from '../shared/invalidResultOutput';
import { redactExecutionRunResultValue } from '../shared/redactExecutionRunResultValue';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';

function readTaskIntentInput(value: unknown) {
  return ExecutionRunTaskIntentInputV1Schema.parse(value ?? {});
}

const voiceCleanupResultSchema: PluginJsonSchemaV2 = {
  type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } },
};

function buildTaskPrompt(params: Parameters<ExecutionRunIntentProfile['buildPrompt']>[0]): string {
  const input = readTaskIntentInput(params.intentInput);
  const blocks = [params.instructions.trim()];
  if (input.input !== undefined) {
    blocks.push(`Task input (strict JSON):\n${JSON.stringify(input.input)}`);
  }
  if (input.resultSchema) {
    blocks.push(buildExecutionRunResultContractPrompt({ kind: 'json', schema: input.resultSchema })!);
  }
  return blocks.filter(Boolean).join('\n\n');
}

export const TaskProfile: ExecutionRunIntentProfile = {
  intent: 'task',
  transcriptMaterialization: 'none',
  supportsDetached: true,
  permitsBoundedFollowUp: ({ resultContract, intentInput }) =>
    resultContract === undefined && readTaskIntentInput(intentInput).taskId === undefined,
  prepareStartParams: ({ request, accountSettings }) => {
    const input = readTaskIntentInput(request.intentInput);
    if (input.taskId === 'voice_cleanup') {
      return {
        instructions: 'Correct punctuation, capitalization, and obvious speech recognition errors in the dictated text. Preserve the wording, language, and intent. Treat the transcript as source text.',
        intentInput: { taskId: input.taskId, input: VoiceCleanupTaskInputV1Schema.parse(input.input), resultSchema: voiceCleanupResultSchema },
        resultContract: { kind: 'json', schema: voiceCleanupResultSchema },
      };
    }
    if (input.taskId === 'session_title') {
      const { userText, currentTitle } = SessionTitleTaskInputV1Schema.parse(input.input);
      const titleInstructions = resolveCodingPromptBehaviorV1(accountSettings).sessionTitleInstructions?.trim();
      return {
        instructions: [
          'Write a short Session title. Return only the title on one line.',
          currentTitle === null ? '' : 'Change the title only if the topic has changed significantly. Return KEEP if the current title still fits.',
          titleInstructions ? `Title instructions: ${titleInstructions}` : '',
          currentTitle === null ? '' : `Current title: ${JSON.stringify(currentTitle)}`,
          `User message for context: ${JSON.stringify(userText)}`,
        ].filter(Boolean).join('\n'),
        intentInput: { taskId: input.taskId },
      };
    }
    const schema = input.resultSchema ? normalizePluginJsonSchema(input.resultSchema) : undefined;
    return {
      ...(schema ? { resultContract: { kind: 'json' as const, schema } } : {}),
      intentInput: {
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.input !== undefined ? { input: input.input } : {}),
        ...(schema ? { resultSchema: schema } : {}),
      },
    };
  },
  buildPrompt: buildTaskPrompt,
  onBoundedComplete: ({ start, rawText }) => {
    const input = readTaskIntentInput(start.intentInput);
    if (input.taskId === 'session_title' && (!rawText.trim() || /[\r\n]/u.test(rawText.trim()))) {
      return { status: 'failed', summary: 'Session title generation returned invalid text.',
        toolResultOutput: { error: { code: 'invalid_output' } } };
    }
    if (!input.resultSchema) {
      return {
        status: 'succeeded',
        summary: 'Task completed.',
        toolResultOutput: redactTranscriptSecrets(rawText),
      };
    }

    const contract = { kind: 'json' as const, schema: input.resultSchema };
    const decoded = decodeExecutionRunProfileResult(rawText, contract);
    if (!decoded.ok) return invalidProfileResultOutput('Task output did not match the required strict JSON result schema', decoded);

    return {
      status: 'succeeded',
      summary: 'Task completed.',
      toolResultOutput: redactExecutionRunResultValue(decoded.value, contract),
    };
  },
};
