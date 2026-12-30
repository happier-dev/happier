import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import {
  compilePluginJsonSchema,
  describePluginJsonSchemaValueIssues,
  isValidPluginJsonSchemaValue,
  normalizePluginJsonSchema,
  type PluginJsonSchemaValueIssue,
} from '../../plugins/actions/jsonSchemaValidation.js';
import { StrictJsonValueSchema, type JsonValue } from '../../json/strictJsonValue.js';
import type { PluginJsonSchemaV2 } from '../../plugins/contributions/jsonSchema.js';
import type { ExecutionRunResultContractV1 } from './resultContractV1.js';

const DecisionResultSchema = lazyZodSchema(() => z.union([
  z.string(),
  z.strictObject({ decision: z.string(), reason: z.optional(z.string()) }),
]));

export type ParsedDecisionResult = Readonly<{
  decision: string;
  reason: string | null;
}>;

/** Parses a Decision result in either admitted form (bare string or `{ decision, reason? }`). */
export function parseDecisionResult(value: unknown): ParsedDecisionResult | null {
  const parsed = DecisionResultSchema.safeParse(value);
  if (!parsed.success) return null;
  if (typeof parsed.data === 'string') return { decision: parsed.data, reason: null };
  const reason = parsed.data.reason !== undefined && parsed.data.reason.trim().length > 0
    ? parsed.data.reason
    : null;
  return { decision: parsed.data.decision, reason };
}

/** A decision is compared by its chosen word. The reason that may come with it never changes the outcome. */
export function projectComparedResultValue(value: JsonValue): JsonValue {
  return parseDecisionResult(value)?.decision ?? value;
}

export type ExecutionRunProfileResultContract =
  | ExecutionRunResultContractV1
  | Readonly<{ kind: 'json'; schema: PluginJsonSchemaV2 }>;

export function normalizeExecutionRunProfileResultContract(
  contract: ExecutionRunProfileResultContract | undefined,
): ExecutionRunProfileResultContract | undefined {
  if (!contract) return undefined;
  if (contract.kind !== 'json') return contract;
  return { kind: 'json', schema: normalizePluginJsonSchema(contract.schema) };
}

export function buildExecutionRunResultContractPrompt(
  contract: ExecutionRunProfileResultContract | undefined,
): string | null {
  if (!contract || contract.kind === 'text') return null;
  if (contract.kind === 'decision') {
    return [
      'Return only one strict JSON string, or a strict JSON object with required "decision" and optional string "reason" (no other fields). The decision must be one of these required values:',
      JSON.stringify(contract.decisions),
    ].join('\n');
  }
  return [
    'Return only one strict JSON value that satisfies this required result schema:',
    JSON.stringify(contract.schema),
  ].join('\n');
}

export type ExecutionRunResultDecodeResult =
  | Readonly<{ ok: true; value: JsonValue | string }>
  | Readonly<{
      ok: false;
      reason: 'not_text' | 'not_json' | 'not_strict_json' | 'decision_not_permitted' | 'schema_mismatch' | 'schema_unavailable';
      issues?: readonly PluginJsonSchemaValueIssue[];
    }>;

export type ExecutionRunResultObservation =
  | Readonly<{ encoding: 'raw_text'; value: string }>
  | Readonly<{ encoding: 'typed'; value: JsonValue }>;

/** Interprets exact text once, or validates a value already decoded by its execution owner. */
export function decodeExecutionRunResultObservation(
  observation: ExecutionRunResultObservation,
  contract: ExecutionRunProfileResultContract | undefined,
): ExecutionRunResultDecodeResult {
  return observation.encoding === 'raw_text'
    ? decodeExecutionRunProfileResult(observation.value, contract)
    : validateExecutionRunProfileResult(observation.value, contract);
}

/** Validates a result that the canonical Execution Run owner already decoded. */
export function validateExecutionRunProfileResult(
  value: JsonValue | string,
  contract: ExecutionRunProfileResultContract | undefined,
): ExecutionRunResultDecodeResult {
  if (!contract || contract.kind === 'text') {
    return typeof value === 'string' ? { ok: true, value } : { ok: false, reason: 'not_text' };
  }
  const strictJson = StrictJsonValueSchema.safeParse(value);
  if (!strictJson.success) return { ok: false, reason: 'not_strict_json' };
  if (contract.kind === 'decision') {
    const decision = parseDecisionResult(strictJson.data);
    return decision !== null && contract.decisions.includes(decision.decision)
      ? { ok: true, value: strictJson.data }
      : { ok: false, reason: 'decision_not_permitted' };
  }
  try {
    const validates = compilePluginJsonSchema(contract.schema);
    return isValidPluginJsonSchemaValue(validates, strictJson.data)
      ? { ok: true, value: strictJson.data }
      : { ok: false, reason: 'schema_mismatch', issues: describePluginJsonSchemaValueIssues(validates) };
  } catch {
    return { ok: false, reason: 'schema_unavailable' };
  }
}

export function decodeExecutionRunProfileResult(
  rawText: string,
  contract: ExecutionRunProfileResultContract | undefined,
): ExecutionRunResultDecodeResult {
  if (!contract || contract.kind === 'text') return { ok: true, value: rawText };
  const decoded = decodeExecutionRunJsonText(rawText);
  return decoded.ok ? validateExecutionRunProfileResult(decoded.value, contract) : decoded;
}

/** Reads one exact JSON answer, with or without a whole-answer code fence. */
export function decodeExecutionRunJsonText(rawText: string): ExecutionRunResultDecodeResult {
  const exactText = rawText.trim();
  // Models may wrap an otherwise exact structured answer in one JSON code
  // block. Only unwrap a whole-answer fence; prose and multiple values still
  // fail JSON parsing, and the declared contract remains authoritative.
  const fenced = /^```(?:json)?[\t ]*\r?\n([\s\S]*?)\r?\n```$/i.exec(exactText);

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(fenced ? fenced[1]! : exactText);
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  const strictJson = StrictJsonValueSchema.safeParse(parsedJson);
  if (!strictJson.success) return { ok: false, reason: 'not_strict_json' };
  return { ok: true, value: strictJson.data };
}
