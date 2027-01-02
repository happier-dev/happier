import { SystemTaskResultSchema } from '../../system/tasks/spec.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ActionSpec } from '../specs/definition.js';
import type { SessionAllowedActionEvent } from './coreInvocation.js';
import type { ActionExecuteResult } from './types.js';
import { SESSION_ALLOWED_FLAG_BLOCKERS, SESSION_ALLOWED_OUTCOME_BY_WORD } from './sessionAllowedOutcomeWords.js';

type Outcome = SessionAllowedActionEvent['outcome'];
type OutputSchema = NonNullable<ActionSpec['outputSchema']>;

const words = ['status', 'outcome', 'kind'] as const;
type WordField = typeof words[number];
const wordFields: ReadonlySet<string> = new Set(words);
const nestedReceiptFields = new Set(['ok', 'success', 'changed', 'status', 'outcome']);
const nestedContentFields = new Set(['contentType', 'format']);

const batchFields = new Set([
  'conflicts', 'errors', 'failed', 'failedRecordingIds', 'failures', 'notReached', 'outcomes', 'skipped', 'skippedPaths',
  'unappliedFields', 'unattemptedRestores', 'unconfirmedExternalSteps', 'unconfirmedServerIds', 'unknownSessionIds',
]);

function closedValues(property: Record<string, unknown>): readonly unknown[] {
  return Array.isArray(property.enum) ? property.enum : [property.const];
}

function declaresBoolean(property: Record<string, unknown>): boolean {
  return property.type === 'boolean' || closedValues(property).some(value => typeof value === 'boolean');
}

// Numeric metadata describes the receipt without saying how many effects took place.
function isNumericMetadata(field: string): boolean {
  return /^(?:v|version|revision|seq|sequence(?:Number)?|timestamp(?:Ms)?|time(?:Ms)?)$/.test(field)
    || /(?:Version|Revision|Seq|Sequence(?:Number)?|Timestamp(?:Ms)?|AtMs|TimeMs)$/.test(field);
}

function isNumericOutput(fragment: Record<string, unknown>): boolean {
  return fragment.type === 'number' || fragment.type === 'integer'
    || closedValues(fragment).some(value => typeof value === 'number');
}

function isUnclassifiedListOrNumber(field: string, fragment: Record<string, unknown>): boolean {
  return fragment.type === 'array' || (!isNumericMetadata(field) && isNumericOutput(fragment));
}

function isOpenOutput(fragment: Readonly<Record<string, unknown>>): boolean {
  if (fragment.type === 'object') return fragment.additionalProperties !== false;
  return fragment.type === undefined && fragment.enum === undefined && fragment.const === undefined
    && fragment.$ref === undefined && fragment.anyOf === undefined && fragment.oneOf === undefined
    && fragment.allOf === undefined;
}

type Declaration = Readonly<{
  open: boolean;
  hasUnclassifiedListOrNumber: boolean;
  nestedReceipts: ReadonlySet<string>;
  unclassifiedWordFields: ReadonlySet<string>;
  words: ReadonlyMap<WordField, ReadonlySet<string>>;
  flags: ReadonlySet<string>;
  batch: ReadonlySet<string>;
  structured: ReadonlySet<WordField>;
}>;

const declarations = new WeakMap<OutputSchema, Declaration>();

/** Project closed discriminants from the Action owner's schema, once for each schema used. */
export function readSessionAllowedOutcomeDeclaration(schema: OutputSchema): Declaration {
  const cached = declarations.get(schema);
  if (cached) return cached;
  const json = readRecord(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }));
  const declaredWords = new Map<WordField, Set<string>>();
  const declaredFlags = new Set<string>();
  const batch = new Set<string>();
  const structured = new Set<WordField>();
  const nestedReceipts = new Set<string>();
  const unclassifiedWordFields = new Set<string>();
  const defs = readRecord(json.$defs);
  let open = false;
  let hasUnclassifiedListOrNumber = false;

  function visit(value: unknown, inspect: (fragment: Record<string, unknown>) => void, visited = new Set<unknown>()) {
    if (visited.has(value)) return;
    visited.add(value);
    const fragment = readRecord(value);
    inspect(fragment);
    const ref = fragment.$ref;
    if (ref === '#') visit(json, inspect, visited);
    if (typeof ref === 'string' && ref.startsWith('#/$defs/')) visit(defs[ref.slice(8)], inspect, visited);
    for (const parts of [fragment.anyOf, fragment.oneOf, fragment.allOf]) {
      if (Array.isArray(parts)) for (const part of parts) visit(part, inspect, visited);
    }
  }

  visit(json, fragment => {
    if (isOpenOutput(fragment)) open = true;
    if (fragment.type === 'array' || isNumericOutput(fragment)) hasUnclassifiedListOrNumber = true;
    const properties = readRecord(fragment.properties);
    for (const field of words) {
      visit(properties[field], property => {
        if ((property.type === 'object' || property.properties !== undefined) && field !== 'kind') structured.add(field);
        for (const value of closedValues(property)) {
          if (typeof value !== 'string') continue;
          let set = declaredWords.get(field);
          if (!set) declaredWords.set(field, set = new Set());
          set.add(value);
        }
      });
    }
    for (const [field, schema] of Object.entries(properties)) {
      visit(schema, property => {
        if (declaresBoolean(property)) declaredFlags.add(field);
        if (!wordFields.has(field) && closedValues(property).some(value => typeof value === 'string')) {
          unclassifiedWordFields.add(field);
        }
        if (isOpenOutput(property)) nestedReceipts.add(field);
        for (const [name, nested] of Object.entries(readRecord(property.properties))) {
          if (nestedReceiptFields.has(name)) nestedReceipts.add(field);
          visit(nested, value => {
            if (isUnclassifiedListOrNumber(name, value)) hasUnclassifiedListOrNumber = true;
            if (!nestedContentFields.has(name)
              && (declaresBoolean(value) || closedValues(value).some(word => typeof word === 'string'))) {
              nestedReceipts.add(field);
            }
          });
        }
        if (isUnclassifiedListOrNumber(field, property)) hasUnclassifiedListOrNumber = true;
        if (property.type !== 'array') return;
        if (batchFields.has(field)) batch.add(field);
        visit(property.items, item => {
          const receipt = readRecord(item.properties);
          for (const name of ['ok', 'success', 'changed', 'outcome', 'status']) {
            visit(receipt[name], discriminant => {
              if (declaresBoolean(discriminant) || closedValues(discriminant).some(value =>
                typeof value === 'string' && SESSION_ALLOWED_OUTCOME_BY_WORD.get(value) === false
                  && /^(failed|refused|denied|skipped|unchanged|conflict|not_found|unavailable)$/.test(value))) {
                batch.add(field);
              }
            });
          }
        });
      });
    }
  });
  const result = {
    open, hasUnclassifiedListOrNumber, nestedReceipts, unclassifiedWordFields, words: declaredWords,
    flags: declaredFlags, structured, batch,
  };
  declarations.set(schema, result);
  return result;
}

/** A receipt's declared flags veto success when the owner says nothing changed. */
export function hasSessionAllowedOutcomeBlocker(
  flags: ReadonlySet<string>,
  output: Readonly<Record<string, unknown>>,
): boolean {
  for (const flag of flags) {
    const blocker = SESSION_ALLOWED_FLAG_BLOCKERS.get(flag);
    if (blocker === undefined || (blocker !== null && output[flag] === blocker)) return true;
  }
  return false;
}

/** The admission already owns the Allow. This projects only the Action's settled effect. */
export function projectSessionAllowedOutcome(spec: ActionSpec, result: ActionExecuteResult, admittedInput?: unknown): Outcome | undefined {
  const project = spec.sessionAllowedOutcome;
  if (project === false) return;
  if (project) return project(result, admittedInput);
  return projectDefaultSessionAllowedOutcome(spec, result);
}

export function projectDefaultSessionAllowedOutcome(
  spec: Pick<ActionSpec, 'outputSchema'>,
  result: ActionExecuteResult,
): Outcome | undefined {
  if (!result.ok || !result.allowedInSession || !spec.outputSchema) return;

  const declaration = readSessionAllowedOutcomeDeclaration(spec.outputSchema);
  const output = readRecord(result.result);
  if (hasSessionAllowedOutcomeBlocker(declaration.flags, output)) return;
  if (declaration.structured.size || declaration.batch.size || declaration.nestedReceipts.size
    || declaration.unclassifiedWordFields.size) return;
  // Some schemas use kind to identify the response type and status/outcome to report its effect.
  const effectFields = (['status', 'outcome'] as const).filter(field => declaration.words.has(field));
  const fields = effectFields.some(field => output[field] !== undefined) || !declaration.words.has('kind')
    ? effectFields : (['kind'] as const);
  let outcome: Outcome | undefined;
  let declared = false;
  for (const field of fields) {
    const allowed = declaration.words.get(field);
    if (!allowed) continue;
    declared = true;
    const value = output[field];
    if (value === undefined) continue;
    const projected = typeof value === 'string' && allowed.has(value) && SESSION_ALLOWED_OUTCOME_BY_WORD.get(value);
    if (!projected) return;
    if (outcome !== 'unknown' && (outcome !== 'partly' || projected === 'unknown')) outcome = projected;
  }
  return declared || declaration.open || declaration.hasUnclassifiedListOrNumber ? outcome : 'done';
}

/** The registered SystemTask owner reports failure inside the Action's completion reply. */
export function projectSessionAllowedSystemTaskOutcome(
  outputSchema: OutputSchema,
  result: ActionExecuteResult,
  envelope: 'completed' | 'result' = 'completed',
): Outcome | undefined {
  if (!result.ok || !result.allowedInSession) return;
  const output = readRecord(result.result);
  if (envelope === 'completed' && output.status !== 'completed') {
    return projectDefaultSessionAllowedOutcome({ outputSchema }, result);
  }

  return SystemTaskResultSchema.safeParse(output.result).data?.ok ? 'done' : undefined;
}

/** The effect owner identifies completed, skipped and uncertain items from its existing receipt. */
export function projectSessionAllowedBatchOutcome(done: number, skipped: number, uncertain = 0): Outcome | undefined {
  if (done > 0) return skipped > 0 || uncertain > 0 ? 'partly' : 'done';
  if (uncertain > 0) return 'unknown';
}

export function projectSessionAllowedItems<T>(
  items: readonly T[],
  project: (item: T) => 'done' | 'unknown' | undefined,
): Outcome | undefined {
  let done = 0;
  let uncertain = 0;
  for (const item of items) {
    const outcome = project(item);
    if (outcome === 'done') done += 1;
    if (outcome === 'unknown') uncertain += 1;
  }
  return projectSessionAllowedBatchOutcome(done, items.length - done - uncertain, uncertain);
}

export function sessionAllowedReceipt<S extends OutputSchema>(
  schema: S,
  project: (receipt: z.output<S>, admittedInput: unknown) => Outcome | undefined,
): NonNullable<Exclude<ActionSpec['sessionAllowedOutcome'], false>> {
  return (result, admittedInput) => {
    if (!result.ok || !result.allowedInSession) return;
    const receipt = schema.safeParse(result.result);
    if (receipt.success) return project(receipt.data, admittedInput);
  };
}
