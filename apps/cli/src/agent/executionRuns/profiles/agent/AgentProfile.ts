import { ExecutionRunAgentIntentInputV1Schema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ExecutionRunResultContractV1Schema } from '@happier-dev/protocol/execution/runs/resultContractV1';

import type {
  ExecutionRunIntentProfile,
  ExecutionRunProfileBoundedCompleteParams,
  ExecutionRunProfileBoundedCompleteResult,
} from '../ExecutionRunIntentProfile';
import { buildExecutionRunResultContractPrompt, decodeExecutionRunProfileResult, normalizeExecutionRunProfileResultContract } from '@happier-dev/protocol/execution/runs/resultContract';
import { invalidProfileResultOutput } from '../shared/invalidResultOutput';
import { redactExecutionRunResultValue } from '../shared/redactExecutionRunResultValue';
import type { ExecutionRunProfileResultContract } from '@happier-dev/protocol';

function readAgentIntentInput(value: unknown) {
  return ExecutionRunAgentIntentInputV1Schema.parse(value ?? {});
}

function readResultContract(
  value: unknown,
  explicit?: ExecutionRunProfileResultContract,
): ExecutionRunProfileResultContract | undefined {
  if (explicit) return explicit;
  const input = readAgentIntentInput(value);
  if (input.resultContract) return ExecutionRunResultContractV1Schema.parse(input.resultContract);
  return input.resultSchema ? { kind: 'json', schema: input.resultSchema } : undefined;
}

function completeAgentTurn({ start, rawText }: ExecutionRunProfileBoundedCompleteParams): ExecutionRunProfileBoundedCompleteResult {
  const contract = readResultContract(start.intentInput, start.resultContract);
  const decoded = decodeExecutionRunProfileResult(rawText, contract);
  if (!decoded.ok) return invalidProfileResultOutput('Agent output did not match the required result contract', decoded);
  const value = redactExecutionRunResultValue(decoded.value, contract);
  return {
    status: 'succeeded',
    summary: typeof value === 'string' ? value : JSON.stringify(value),
    toolResultOutput: value,
  };
}

export const AgentProfile: ExecutionRunIntentProfile = {
  intent: 'agent',
  supportsDetached: true,
  permitsBoundedFollowUp: ({ intentInput, resultContract }) => readResultContract(intentInput, resultContract) === undefined,
  transcriptMaterialization: 'completion',
  prepareStartParams: ({ request }) => {
    const input = readAgentIntentInput(request.intentInput);
    const resultContract = normalizeExecutionRunProfileResultContract(
      readResultContract(
        input,
        request.resultContract
          ? ExecutionRunResultContractV1Schema.parse(request.resultContract)
          : undefined,
      ),
    );
    return {
      intentInput: {
        ...(input.input !== undefined ? { input: input.input } : {}),
      },
      ...(resultContract ? { resultContract } : {}),
    };
  },
  buildPrompt: (params) => {
    const input = readAgentIntentInput(params.intentInput);
    const blocks = [params.instructions.trim()];
    if (input.input !== undefined) {
      blocks.push(`Task input (strict JSON):\n${JSON.stringify(input.input)}`);
    }
    const resultPrompt = buildExecutionRunResultContractPrompt(readResultContract(input, params.resultContract));
    if (resultPrompt) blocks.push(resultPrompt);
    return blocks.filter(Boolean).join('\n\n');
  },
  onBoundedComplete: completeAgentTurn,
  onTurnComplete: completeAgentTurn,
};
