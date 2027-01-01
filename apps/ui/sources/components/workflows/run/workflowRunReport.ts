import { parseDecisionResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { isJsonObject, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type {
  WorkflowDefinitionV1,
  WorkflowResultContract,
} from '@happier-dev/protocol/workflows/workflowV1';
import { readReviewImproveStopReasonV1 } from '@happier-dev/protocol/reviews/reviewApplyV1';

import { localizeWorkflowBuiltinResult } from '../presentation/workflowBuiltinInputPresentation';
import { formatWorkflowLoopEnd, readWorkflowFinalLoopOutcome } from '../presentation/workflowTriggerRunFoldPresentation';

/** What a finished Run's Report card reads: the authored final output's value and the contract it was produced under. */
export type WorkflowRunReport = Readonly<{
  value: JsonValue;
  /** Absent when the reported path lands below the producer's declared fields; the value then reads by shape. */
  contract: WorkflowResultContract | undefined;
  /** The value as it reads, where a built-in has words for it; Raw JSON and Copy keep `value`. */
  shown?: JsonValue;
  /** The document the reported Action saved; Open result opens it, and its id is left out of `value`. */
  savedArtifactId?: string;
  /** The result only records how its loop ended, which the Run's outcome says; `value` is that end in words, or null. */
  loopEnd?: true;
}>;

/** A Decision as the result contract admits it: the chosen value and, when the step gave one, why. */
export type WorkflowRunReportDecision = Readonly<{
  value: string;
  reason: string | null;
}>;

/**
 * Reads a Decision result through the canonical protocol `parseDecisionResult` owner.
 * Anything else is not a Decision reading and returns `null`.
 */
export function readWorkflowRunReportDecision(
  report: WorkflowRunReport,
): WorkflowRunReportDecision | null {
  if (report.contract?.kind !== 'decision') return null;
  const parsed = parseDecisionResult(report.value);
  return parsed === null ? null : { value: parsed.decision, reason: parsed.reason };
}

function contractAtPath(
  contract: WorkflowResultContract | undefined,
  path: readonly (string | number)[],
): WorkflowResultContract | undefined {
  if (path.length === 0) return contract;
  if (contract?.kind !== 'json') return undefined;
  let schema: PluginJsonSchemaV2 | undefined = contract.schema;
  for (const part of path) {
    if (schema === undefined) return undefined;
    schema =
      typeof part === 'number'
        ? Array.isArray(schema.items) ? schema.items[part] : schema.items
        : schema.properties?.[part];
  }
  // Only an object the producer declared field by field keeps its field names; anything else reads by shape.
  return schema?.type === 'object' && schema.properties !== undefined
    ? { kind: 'json', schema }
    : undefined;
}

/**
 * The Report card's reading of a Run: only a finished Run whose definition names a final output and whose
 * result the Run owner already read has one. It reads no invocation body; the value is the Run's own result.
 */
export function resolveWorkflowRunReport(
  input: Readonly<{
    definition: WorkflowDefinitionV1 | null;
    result: JsonValue | undefined;
    catalogRef?: string | null;
  }>,
): WorkflowRunReport | null {
  const finalOutput = input.definition?.finalOutput;
  if (
    finalOutput === undefined ||
    input.result === undefined ||
    input.result === null
  )
    return null;
  const producer = findWorkflowBlock(
    input.definition!,
    finalOutput.producer.blockId,
  );
  const producerContract =
    producer?.kind === 'code' ? producer.output
      : producer?.kind === 'step' || producer?.kind === 'wait' ? producer.result
        : undefined;
  if (producer?.kind === 'action' && isJsonObject(input.result)
    && typeof input.result.artifactId === 'string') {
    const { artifactId, ...value } = input.result;
    return { value, contract: undefined, savedArtifactId: artifactId };
  }
  const loopOutcome = producer?.kind === 'loop' && finalOutput.path.length === 1 && finalOutput.path[0] === 'outcome'
    ? readWorkflowFinalLoopOutcome(input.result) : null;
  if (loopOutcome?.kind === 'decision' && readReviewImproveStopReasonV1(loopOutcome) === null) {
    // The choice an authored loop ended on reads like any other Decision.
    const { value: decision, reason } = loopOutcome;
    return { value: { decision, ...(reason === undefined ? {} : { reason }) }, contract: { kind: 'decision', decisions: [decision] } };
  }
  if (loopOutcome !== null) {
    return { value: formatWorkflowLoopEnd(loopOutcome, input.catalogRef), contract: undefined, loopEnd: true };
  }
  const localized = producer?.kind === 'action' && finalOutput.path.length === 0 && input.catalogRef
    ? localizeWorkflowBuiltinResult(input.catalogRef, input.result) : null;
  if (localized !== null) {
    return { value: input.result, shown: localized.shown, contract: { kind: 'json', schema: { type: 'object',
      properties: Object.fromEntries(Object.entries(localized.titles).map(([name, title]) => [name, { title }])) } } };
  }
  return {
    value: input.result,
    contract: contractAtPath(producerContract, finalOutput.path),
  };
}
