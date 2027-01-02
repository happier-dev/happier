import { BrowserCheckOutcomeV1Schema, type BrowserCheckOutcomeV1 } from '../browser/automation/v1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PluginJsonSchemaV2Schema } from '../plugins/contributions/jsonSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WORKFLOW_BROWSER_CHECK_NOT_MET } from './workflowOperationErrorCodeV1.js';
import { isJsonObject, type JsonValue } from '../json/strictJsonValue.js';
import type { PluginJsonSchemaV2, PluginJsonValueV2 } from '../plugins/contributions/jsonSchema.js';
import { resolveWorkflowDecisionModeResultContractV1, type WorkflowBlock, type WorkflowResultContract, type WorkflowStep } from './workflowV1.js';

const workflowTestCheckObservationV1Schema = lazyZodSchema(() => z.strictObject({
  check: z.pick(BrowserCheckOutcomeV1Schema, { met: true, expected: true, observed: true }),
}));

export function workflowTestCheckResultContractV1(): WorkflowStep['result'] {
  const observation = z.extend(workflowTestCheckObservationV1Schema, { check: z.extend(workflowTestCheckObservationV1Schema.shape.check, {
    expected: z.string().check(z.regex(/\S/)), observed: z.string().check(z.regex(/\S/)),
  }) });
  const { $schema: _schema, ...shape } = z.toJSONSchema(observation, { target: 'draft-07' });
  return { kind: 'json', schema: PluginJsonSchemaV2Schema.parse({ ...shape, title: 'Happier browser check observation v1' }) };
}

/** Read a stored observation by its value, regardless of how its schema was authored. */
export function readWorkflowTestStepCheckV1(step: WorkflowStep, stored: JsonValue): BrowserCheckOutcomeV1 | undefined {
  if (step.result.kind !== 'json') return undefined;
  return workflowTestCheckObservationV1Schema.safeParse(readWorkflowStepResult(step, stored).value).data?.check;
}

export function readWorkflowTestCheckFailureV1(purpose: 'test' | 'suite' | undefined, check?: Pick<BrowserCheckOutcomeV1, 'met'>) {
  return purpose === 'test' && check?.met === false ? WORKFLOW_BROWSER_CHECK_NOT_MET : undefined;
}

export function readWorkflowTestStepCheckFailureV1(purpose: 'test' | 'suite' | undefined, step: WorkflowStep, stored: JsonValue) {
  if (purpose !== 'test') return undefined;
  const check = readWorkflowTestStepCheckV1(step, stored);
  const code = readWorkflowTestCheckFailureV1(purpose, check);
  return code && check ? { code, message: check.observed } : undefined;
}

/**
 * The finite named-field projection of a result contract (04 §6.1).
 *
 * A result contract is a full JSON Schema, validated at runtime by
 * `validateExecutionRunProfileResult`. Named-field authoring, the review value
 * editor, the reference pickers and the validator's field check all read the
 * same small subset through this one owner:
 *
 *   { type: 'object', properties?, required?, additionalProperties?: false }
 *
 * where each property is Yes/No (`boolean`), Text (`string`), Number
 * (`number`), Choice (`string` + non-empty unique string `enum`) or List
 * (`array` of `boolean`/`string`/`number` items), optionally with `title` and
 * `description`, with text length constraints preserved. Anything else projects to `advanced` and is never rewritten
 * by the builder: the projection is exact, so `build(project(x))` equals `x`
 * for every projectable contract.
 */
const workflowCodeResultReservedFields = [
  { name: 'outcome', types: ['string'], description: 'a string' },
  { name: 'decision', types: ['string'], description: 'a string' },
  { name: 'fingerprint', types: ['string', 'number', 'null'], description: 'a string, number, or null' },
  { name: 'summary', types: ['string', 'null'], description: 'a string or null' },
] as const;

function readCodeResultValueType(value: unknown): string {
  return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
}

function codeResultAllowsType(allowed: readonly string[], type: string): boolean {
  return allowed.includes(type === 'integer' ? 'number' : type);
}

export function findInvalidWorkflowCodeResultFields(readType: (field: string) => string | undefined) {
  return workflowCodeResultReservedFields.filter(({ name, types }) => {
    const fieldType = readType(name);
    return fieldType !== undefined && !codeResultAllowsType(types, fieldType);
  });
}

export function readWorkflowCodeResultValueError(value: unknown): string | undefined {
  if (readCodeResultValueType(value) !== 'object') {
    return 'Code step output must be a JSON object.';
  }
  const record = value as Record<string, unknown>;
  const [invalid] = findInvalidWorkflowCodeResultFields(name => {
    const field = record[name];
    return field === undefined ? undefined : readCodeResultValueType(field);
  });
  return invalid && `Code step output field "${invalid.name}" must be ${invalid.description} when present.`;
}

/** Proves exclusions from local constraints and alternatives. Other schema relationships stay with runtime validation. */
function schemaExcludesCodeResult(
  schema: PluginJsonSchemaV2,
  excludes: (schema: PluginJsonSchemaV2) => boolean,
): boolean {
  if (schema.$ref !== undefined) return false;
  const branchExcludes = (branch: PluginJsonSchemaV2) => schemaExcludesCodeResult(branch, excludes);
  return excludes(schema)
    || schema.allOf?.some(branchExcludes) === true
    || schema.anyOf?.every(branchExcludes) === true
    || schema.oneOf?.every(branchExcludes) === true;
}

function schemaKeywordsExcludeCodeResult(
  schema: PluginJsonSchemaV2,
  allowedTypes: readonly string[],
  rejectsLiteral: (value: PluginJsonValueV2) => boolean,
): boolean {
  return (schema.type !== undefined && !codeResultAllowsType(allowedTypes, schema.type))
    || (schema.const !== undefined && rejectsLiteral(schema.const))
    || schema.enum?.every(rejectsLiteral) === true;
}

function requiredCodeResultFieldIsIncompatible(
  schema: PluginJsonSchemaV2,
  { name, types }: (typeof workflowCodeResultReservedFields)[number],
): boolean {
  if (!schemaExcludesCodeResult(schema, branch => branch.required?.includes(name) === true)) return false;
  return schemaExcludesCodeResult(schema, branch => {
    const property = branch.properties?.[name];
    return property !== undefined && schemaExcludesCodeResult(property, constraint => schemaKeywordsExcludeCodeResult(
      constraint, types, value => !codeResultAllowsType(types, readCodeResultValueType(value)),
    ));
  });
}

export function findInvalidWorkflowCodeResultDeclaration(
  schema: PluginJsonSchemaV2,
): readonly Readonly<{ path: readonly string[]; message: string }>[] {
  const invalidFields = workflowCodeResultReservedFields.filter(field => {
    const type = schema.properties?.[field.name]?.type;
    return (type !== undefined && !codeResultAllowsType(field.types, type))
      || requiredCodeResultFieldIsIncompatible(schema, field);
  });
  if (invalidFields.length > 0) {
    return invalidFields.map(({ name, description }) => ({
      path: ['properties', name],
      message: `Code step output field "${name}" must be ${description} when present.`,
    }));
  }
  if (schemaExcludesCodeResult(schema, branch => (
    schemaKeywordsExcludeCodeResult(branch, ['object'], value => readWorkflowCodeResultValueError(value) !== undefined)
    || (branch !== schema && workflowCodeResultReservedFields.some(field => requiredCodeResultFieldIsIncompatible(branch, field)))
  ))) {
    return [{ path: [], message: 'Code step output schema must allow a JSON object with valid Code result fields.' }];
  }
  return [];
}

const DEFAULT_WORKFLOW_CODE_RESULT_CONTRACT = {
  kind: 'json',
  schema: { type: 'object', additionalProperties: true },
} as const satisfies WorkflowResultContract;

/** Legacy Text and omitted declarations both describe Code's open object output. */
export function resolveWorkflowCodeResultContract(block: Extract<WorkflowBlock, { kind: 'code' }>) {
  const declared = block.output?.kind === 'text' ? undefined : block.output;
  return { effective: declared ?? DEFAULT_WORKFLOW_CODE_RESULT_CONTRACT, declared };
}

const DECISION_RESULT_FIELD = 'decision';

export function workflowCodeDecisionOutput(block: WorkflowBlock | undefined) {
  return block?.kind === 'code' && block.output?.kind === 'decision' ? block.output : undefined;
}

/** Older review clients can submit the chosen word itself. Code records the same object as its worker. */
export function storeWorkflowCodeResult(block: WorkflowBlock, value: JsonValue | undefined): JsonValue | undefined {
  return typeof value === 'string' && workflowCodeDecisionOutput(block) !== undefined
    ? { [DECISION_RESULT_FIELD]: value }
    : value;
}

export const WORKFLOW_RESULT_FIELD_TYPES = [
  'boolean',
  'text',
  'number',
  'choice',
  'list',
] as const;
export type WorkflowResultFieldType =
  (typeof WORKFLOW_RESULT_FIELD_TYPES)[number];
export const WORKFLOW_RESULT_LIST_ITEM_TYPES = [
  'text',
  'number',
  'boolean',
] as const;
export type WorkflowResultListItemType =
  (typeof WORKFLOW_RESULT_LIST_ITEM_TYPES)[number];

export type WorkflowResultField = Readonly<{
  name: string;
  type: WorkflowResultFieldType;
  required: boolean;
  description?: string;
  /** Preserved from an imported schema; the editor names a field by its key. */
  title?: string;
  /** Choice values, in order. */
  choices?: readonly string[];
  /** List item type. */
  itemType?: WorkflowResultListItemType;
  /** Imported text constraints remain attached through named-field edits. */
  minLength?: number;
  maxLength?: number;
}>;

export type WorkflowResultFieldsProjection =
  | Readonly<{ kind: 'text' }>
  | Readonly<{ kind: 'decision'; decisions: readonly string[] }>
  | Readonly<{
      kind: 'fields';
      fields: readonly WorkflowResultField[];
      closed: boolean;
    }>
  | Readonly<{ kind: 'advanced' }>;

const ROOT_KEYS = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
]);
const FIELD_KEYS = new Set(['type', 'title', 'description', 'enum', 'items', 'minLength', 'maxLength']);

/** One authoring rule for the editor and definition edits; retained other keys stay advanced. */
export function isWorkflowResultFieldNameValid(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]*$/u.test(name);
}

/** Inspect raw authoring input before the shared JSON Schema parser can drop an unsupported key. */
export function findInvalidWorkflowResultFieldName(result: unknown): string | null {
  if (typeof result !== 'object' || result === null || !('kind' in result) || result.kind !== 'json'
    || !('schema' in result) || typeof result.schema !== 'object' || result.schema === null
    || !('properties' in result.schema) || typeof result.schema.properties !== 'object' || result.schema.properties === null) return null;
  return Object.keys(result.schema.properties).find((name) => !isWorkflowResultFieldNameValid(name)) ?? null;
}

const SCALAR_SCHEMA_TYPE = {
  text: 'string',
  number: 'number',
  boolean: 'boolean',
} as const;

function readScalarType(
  type: PluginJsonSchemaV2['type'],
): WorkflowResultListItemType | null {
  return type === 'string'
    ? 'text'
    : type === 'number'
      ? 'number'
      : type === 'boolean'
        ? 'boolean'
        : null;
}

function projectField(
  name: string,
  schema: PluginJsonSchemaV2,
  required: boolean,
): WorkflowResultField | null {
  if (Object.keys(schema).some((key) => !FIELD_KEYS.has(key))) return null;
  if (schema.title !== undefined && typeof schema.title !== 'string')
    return null;
  if (schema.type !== 'string' && (schema.minLength !== undefined || schema.maxLength !== undefined)) return null;
  const base = {
    name,
    required,
    ...(schema.description === undefined
      ? {}
      : { description: schema.description }),
    ...(schema.title === undefined ? {} : { title: schema.title }),
    ...(schema.minLength === undefined ? {} : { minLength: schema.minLength }),
    ...(schema.maxLength === undefined ? {} : { maxLength: schema.maxLength }),
  };
  if (schema.type === 'array') {
    if (schema.enum !== undefined || schema.items === undefined) return null;
    const items = schema.items;
    if (Array.isArray(items)) return null;
    if (Object.keys(items).some((key) => key !== 'type')) return null;
    const itemType = readScalarType(items.type);
    return itemType === null ? null : { ...base, type: 'list', itemType };
  }
  if (schema.items !== undefined) return null;
  if (schema.enum !== undefined) {
    const choices = schema.enum;
    if (
      schema.type !== 'string' ||
      // An empty list is a Choice still being authored; the editor asks for a value.
      !choices.every(
        (value): value is string =>
          typeof value === 'string' && value.length > 0,
      ) ||
      new Set(choices).size !== choices.length
    )
      return null;
    return { ...base, type: 'choice', choices };
  }
  const scalar = readScalarType(schema.type);
  return scalar === null ? null : { ...base, type: scalar };
}

/** Reads a result contract as named fields when, and only when, it is exactly representable. */
export function projectWorkflowResultFields(
  result: WorkflowResultContract | undefined,
): WorkflowResultFieldsProjection {
  if (result === undefined || result.kind === 'text') return { kind: 'text' };
  if (result.kind === 'decision')
    return { kind: 'decision', decisions: result.decisions };
  const schema = result.schema;
  if (
    schema.type !== 'object' ||
    Object.keys(schema).some((key) => !ROOT_KEYS.has(key))
  )
    return { kind: 'advanced' };
  if (
    schema.additionalProperties !== undefined &&
    schema.additionalProperties !== false
  )
    return { kind: 'advanced' };
  const properties = schema.properties ?? {};
  const required = schema.required ?? [];
  const requiredSet = new Set(required);
  if (
    requiredSet.size !== required.length ||
    required.some((name) => !Object.hasOwn(properties, name))
  ) {
    return { kind: 'advanced' };
  }
  const fields: WorkflowResultField[] = [];
  for (const [name, property] of Object.entries(properties)) {
    if (!isWorkflowResultFieldNameValid(name)) return { kind: 'advanced' };
    const field = projectField(name, property, requiredSet.has(name));
    if (field === null) return { kind: 'advanced' };
    fields.push(field);
  }
  return {
    kind: 'fields',
    fields,
    closed: schema.additionalProperties === false,
  };
}

function projectWorkflowBlockAnswerFields(
  block: WorkflowBlock,
): WorkflowResultFieldsProjection | null {
  if (block.kind === 'step' && block.decisionMode !== undefined) {
    const { properties, required } = resolveWorkflowDecisionModeResultContractV1(block.decisionMode, 'stored').schema;
    const fields = Object.entries(properties ?? {}).flatMap(([name, schema]) => {
      // References need the field type. The original stored schema still owns numeric bounds.
      const { minimum: _minimum, maximum: _maximum, ...fieldSchema } = schema;
      const field = projectField(name, fieldSchema, required?.includes(name) === true);
      return field === null ? [] : [field];
    });
    return { kind: 'fields', fields, closed: true };
  }
  const codeDecision = workflowCodeDecisionOutput(block);
  if (codeDecision !== undefined) return { kind: 'fields', closed: true, fields: [
    { name: DECISION_RESULT_FIELD, type: 'choice', required: true, choices: codeDecision.decisions },
    { name: 'reason', type: 'text', required: false },
  ] };
  if (block.kind === 'step' || block.kind === 'wait') return projectWorkflowResultFields(block.result);
  if (block.kind !== 'code') return null;
  return projectWorkflowResultFields(resolveWorkflowCodeResultContract(block).effective);
}

const IMAGE_RESULT_VALUE = 'value';
export const WORKFLOW_IMAGE_RESULT_COUNT_FIELD = 'consumedImageCount';

export function workflowBlockResultValuePath(block: WorkflowBlock): readonly string[] {
  return block.kind === 'step' && block.imageInputs?.length ? [IMAGE_RESULT_VALUE] : [];
}

/** Records the validated answer with its image receipt when the step has image references. */
export function storeWorkflowStepResult(step: WorkflowStep, value: JsonValue, consumedImageCount = 0): JsonValue {
  return workflowBlockResultValuePath(step).length === 0 ? value : imageReceipt(value, consumedImageCount);
}

function imageReceipt(value: JsonValue, consumedImageCount: number): JsonValue {
  return { [IMAGE_RESULT_VALUE]: value, [WORKFLOW_IMAGE_RESULT_COUNT_FIELD]: consumedImageCount };
}

function readImageReceipt(stored: JsonValue): { value: JsonValue; consumedImageCount: number } | undefined {
  if (!isJsonObject(stored) || !Object.hasOwn(stored, IMAGE_RESULT_VALUE)) return undefined;
  const count = stored[WORKFLOW_IMAGE_RESULT_COUNT_FIELD];
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return undefined;
  return { value: stored[IMAGE_RESULT_VALUE]!, consumedImageCount: count };
}

/** Reads the answer for Review and preserves its observed image count on edits. */
export function readWorkflowStepResult(step: WorkflowStep, stored: JsonValue): {
  value: JsonValue;
  consumedImageCount?: number;
} {
  return (workflowBlockResultValuePath(step).length > 0 ? readImageReceipt(stored) : undefined) ?? { value: stored };
}

/** Native completion settles the image receipt around the latest published answer. */
export function settlePublishedWorkflowStepImageReceipt(stored: JsonValue, count: number): JsonValue {
  const receipt = readImageReceipt(stored);
  return imageReceipt(receipt ? receipt.value : stored, count);
}

type WorkflowBlockResultFieldsProjection = Readonly<{ valuePath: readonly string[] }> & (
  | Exclude<WorkflowResultFieldsProjection, { kind: 'fields' }>
  | Readonly<{
      kind: 'fields';
      fields: readonly (WorkflowResultField & Readonly<{ path: readonly string[] }>)[];
      closed: boolean;
    }>
);

/** Reference paths into the recorded result, as distinct from the answer contract. */
export function projectWorkflowBlockResultFields(block: WorkflowBlock): WorkflowBlockResultFieldsProjection | null {
  const projection = projectWorkflowBlockAnswerFields(block);
  if (projection === null) return null;
  const valuePath = workflowBlockResultValuePath(block);
  return projection.kind === 'fields'
    ? { ...projection, valuePath, fields: projection.fields.map(field => ({ ...field, path: [...valuePath, field.name] })) }
    : { ...projection, valuePath };
}

/**
 * Writes named fields back as the canonical contract. `closed` defaults to
 * true for new contracts so later steps can rely on exactly these fields; an
 * open loaded contract stays open. Required names follow field order.
 */
export function buildWorkflowResultFieldsContract(
  fields: readonly WorkflowResultField[],
  options: Readonly<{ closed?: boolean }> = {},
): Extract<WorkflowResultContract, { kind: 'json' }> {
  const properties = Object.fromEntries(fields.map((field): [string, PluginJsonSchemaV2] => {
    const described = {
      ...(field.minLength === undefined || (field.type !== 'text' && field.type !== 'choice') ? {} : { minLength: field.minLength }),
      ...(field.maxLength === undefined || (field.type !== 'text' && field.type !== 'choice') ? {} : { maxLength: field.maxLength }),
      ...(field.title === undefined ? {} : { title: field.title }),
      ...(field.description === undefined || field.description === ''
        ? {}
        : { description: field.description }),
    };
    return [field.name,
      field.type === 'list'
        ? {
            type: 'array',
            ...described,
            items: { type: SCALAR_SCHEMA_TYPE[field.itemType ?? 'text'] },
          }
        : field.type === 'choice'
          ? { type: 'string', ...described, enum: [...(field.choices ?? [])] }
          : { type: SCALAR_SCHEMA_TYPE[field.type], ...described }];
  }));
  const required = fields
    .filter((field) => field.required)
    .map((field) => field.name);
  return {
    kind: 'json',
    schema: {
      type: 'object',
      properties,
      ...(required.length === 0 ? {} : { required }),
      ...(options.closed === false ? {} : { additionalProperties: false }),
    },
  };
}

/**
 * The field names a later step can rely on: a closed named-field contract
 * declares exactly these, so a reference to any other first path segment can
 * never resolve. Open and advanced contracts declare no closed set.
 */
export function readWorkflowClosedResultFieldNames(
  result: WorkflowResultContract | WorkflowBlock | undefined,
): ReadonlySet<string> | null {
  const projection = result !== undefined && 'id' in result
    ? projectWorkflowBlockResultFields(result)
    : projectWorkflowResultFields(result);
  return projection?.kind === 'fields' && projection.closed
    ? new Set(projection.fields.map((field) => field.name))
    : null;
}

/**
 * A Session step's result is read from the reply as the transcript writer stored it, with registered
 * secret values masked. When that stored reply no longer decodes and carries the mask, the step fails
 * with this cause: a registered secret value equalled part of the reply (an option, a word or a digit).
 */
export const WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE = 'session_reply_secret_masked';
