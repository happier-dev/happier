import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { createStoredReadSchema, replaceStoredObject } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

import type {
  WorkflowBlock,
  WorkflowDefinitionV1,
  WorkflowIngressContextV1,
  WorkflowValidationIssue,
} from './workflowV1.js';
import { validateWorkflowDefinition, type ValidateWorkflowDefinitionOptions } from './workflowValidationV1.js';
import { appendWorkflowYamlFields, readYamlDocument, serializeWorkflowYaml } from './workflowDocumentYaml.js';
export { editWorkflowYamlLocatorsV1 } from './workflowDocumentYaml.js';

import { readWorkflowDocumentAuthoredDetailsV1, WorkflowDocumentAuthoredDetailsV1Schema, type WorkflowDocumentV1, type WorkflowDocumentYamlLocationV1 } from './workflowDocumentSchemasV1.js';
export { WorkflowDocumentV1Schema, WorkflowDocumentParseFailureV1Schema, readWorkflowDocumentAuthoredDetailsV1,
  type WorkflowDocumentAuthoredDetailsV1, type WorkflowDocumentV1, type WorkflowDocumentYamlLocationV1 } from './workflowDocumentSchemasV1.js';

export type WorkflowDocumentParseErrorCodeV1 =
  | 'workflow_document_invalid_json'
  | 'workflow_document_invalid_yaml'
  | 'workflow_document_unsupported_version'
  | 'workflow_document_invalid'
  | 'workflow_document_invalid_definition';

export type WorkflowDocumentParseResultV1 =
  | Readonly<{ ok: true; document: WorkflowDocumentV1 }>
  | Readonly<{
    ok: false;
    code: WorkflowDocumentParseErrorCodeV1;
    issues: readonly WorkflowValidationIssue[];
    yamlLocation?: WorkflowDocumentYamlLocationV1;
    title?: string;
    description?: string;
    normalizedDefinition?: WorkflowDefinitionV1;
    version?: unknown;
  }>;

export class WorkflowDocumentParseErrorV1 extends TypeError {
  readonly code: WorkflowDocumentParseErrorCodeV1;

  constructor(code: WorkflowDocumentParseErrorCodeV1, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WorkflowDocumentParseErrorV1';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const WorkflowDocumentIngressEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('happier.workflow'),
  version: z.literal(1),
  ...WorkflowDocumentAuthoredDetailsV1Schema.shape,
  definition: z.unknown(),
}));

const workflowDocumentStoredReadSchema = createStoredReadSchema(WorkflowDocumentIngressEnvelopeV1Schema);

/**
 * Canonical ingress-aware document owner. It classifies the wrapper, delegates
 * definition normalization to the one workflow validator, and never exposes a
 * recursive schema exception to a UI or CLI boundary.
 */
export function parseWorkflowDocumentIngressV1(
  value: unknown,
  context?: WorkflowIngressContextV1,
  options?: Pick<ValidateWorkflowDefinitionOptions, 'forAuthoring'>,
): WorkflowDocumentParseResultV1 {
  return parseWorkflowDocumentEnvelope(value, WorkflowDocumentIngressEnvelopeV1Schema, context, options);
}

function parseWorkflowDocumentEnvelope(value: unknown, schema: typeof WorkflowDocumentIngressEnvelopeV1Schema,
  context?: WorkflowIngressContextV1, options?: Pick<ValidateWorkflowDefinitionOptions, 'forAuthoring'>): WorkflowDocumentParseResultV1 {
  const envelope = schema.safeParse(value);
  if (!envelope.success) {
    if (
      isRecord(value)
      && value.kind === 'happier.workflow'
      && Object.hasOwn(value, 'version')
      && value.version !== 1
    ) {
      return {
        ok: false,
        code: 'workflow_document_unsupported_version',
        issues: [],
        version: value.version,
      };
    }
    return { ok: false, code: 'workflow_document_invalid', issues: [] };
  }

  const validation = validateWorkflowDefinition(envelope.data.definition, { context, ...options });
  if (!validation.valid || validation.normalizedDefinition === undefined) {
    return {
      ok: false,
      code: 'workflow_document_invalid_definition',
      ...readWorkflowDocumentAuthoredDetailsV1(envelope.data),
      issues: validation.issues,
      ...(validation.normalizedDefinition === undefined
        ? {}
        : { normalizedDefinition: validation.normalizedDefinition }),
    };
  }
  return {
    ok: true,
    document: {
      ...envelope.data,
      definition: validation.normalizedDefinition,
    },
  };
}

export function parseWorkflowDocumentJsonIngressV1(
  json: string,
  context?: WorkflowIngressContextV1,
): WorkflowDocumentParseResultV1 {
  let value: unknown;
  try {
    value = JSON.parse(json) as unknown;
  } catch {
    return { ok: false, code: 'workflow_document_invalid_json', issues: [] };
  }
  return parseWorkflowDocumentIngressV1(value, context);
}

/** Select the typed import operand for a document picked or piped as text. */
export async function readWorkflowDocumentSourceV1(source: string): Promise<Readonly<{ json: string } | { yaml: string }>> {
  if (!/^\{\s*(?:"|$)/u.test(source.trimStart())) return { yaml: source };
  try {
    JSON.parse(source);
    return { json: source };
  } catch {
    // Flow YAML can open with a quoted key. Keep JSON diagnostics when neither syntax parses.
    return (await readYamlDocument(source)).ok ? { yaml: source } : { json: source };
  }
}

/** Declarative YAML uses the same ingress as JSON, without aliases, custom tags or merges. */
export async function parseWorkflowDocumentYamlIngressV1(
  yaml: string,
  context?: WorkflowIngressContextV1,
  options?: Pick<ValidateWorkflowDefinitionOptions, 'forAuthoring'> & Readonly<{ previousStoredYaml?: string }>,
): Promise<WorkflowDocumentParseResultV1> {
  const parsed = await readYamlDocument(yaml);
  if (!parsed.ok) return { ...parsed, code: 'workflow_document_invalid_yaml', issues: [] };
  const exact = parseWorkflowDocumentIngressV1(parsed.value, context, options);
  if (exact.ok || options?.previousStoredYaml === undefined) return exact;
  const previous = await readYamlDocument(options.previousStoredYaml);
  const fields = WorkflowDocumentIngressEnvelopeV1Schema.shape;
  if (!previous.ok || !sameStrictJsonValue(replaceStoredObject(fields, previous.value, null),
    replaceStoredObject(fields, parsed.value, null))) return exact;
  return parseWorkflowDocumentEnvelope(parsed.value, workflowDocumentStoredReadSchema, context, options);
}

/** Read a retained repository file while keeping the executable definition exact. */
export async function readStoredWorkflowDocumentYamlV1(
  yaml: string, context?: WorkflowIngressContextV1,
): Promise<WorkflowDocumentParseResultV1> {
  const parsed = await readYamlDocument(yaml);
  if (parsed.ok) return parseWorkflowDocumentEnvelope(parsed.value, workflowDocumentStoredReadSchema, context);
  return { ...parsed, code: 'workflow_document_invalid_yaml', issues: [] };
}

/** Keep retained wrapper fields when saving over this same file. */
export async function replaceStoredWorkflowDocumentYamlV1(previous: string, next: string): Promise<string> {
  const retained = await readYamlDocument(previous);
  if (!retained.ok) return next;
  const shape = WorkflowDocumentIngressEnvelopeV1Schema.shape;
  const extra = replaceStoredObject(shape, retained.value, null);
  if (!extra || previous === next) return next;
  const authored = await readYamlDocument(next);
  return authored.ok && sameStrictJsonValue(extra, replaceStoredObject(shape, authored.value, null))
    ? next : appendWorkflowYamlFields(next, extra);
}

function throwWorkflowDocumentParseFailure(
  result: Exclude<WorkflowDocumentParseResultV1, Readonly<{ ok: true }>>,
): never {
  if (result.code === 'workflow_document_unsupported_version') {
    throw new WorkflowDocumentParseErrorV1(
      result.code,
      `Unsupported Workflow document version: ${String(result.version)}`,
    );
  }
  throw new WorkflowDocumentParseErrorV1(
    result.code === 'workflow_document_invalid_definition'
      ? 'workflow_document_invalid'
      : result.code,
    result.code === 'workflow_document_invalid_json'
      ? 'Workflow document is not valid JSON'
      : 'Workflow document does not match the version 1 schema',
  );
}

export function parseWorkflowDocumentV1(value: unknown): WorkflowDocumentV1 {
  const result = parseWorkflowDocumentIngressV1(value);
  if (result.ok) return result.document;
  return throwWorkflowDocumentParseFailure(result);
}

export function parseWorkflowDocumentJsonV1(json: string): WorkflowDocumentV1 {
  const result = parseWorkflowDocumentJsonIngressV1(json);
  if (result.ok) return result.document;
  return throwWorkflowDocumentParseFailure(result);
}

/** Schema-owned JSON interchange preserves authored field order; identity hashing remains canonical. */
export function serializeWorkflowDocumentJsonV1(document: unknown): string {
  return JSON.stringify(parseWorkflowDocumentV1(document));
}

/** Portable YAML is generated from the same validated document as JSON interchange. */
export async function serializeWorkflowDocumentYamlV1(document: unknown): Promise<string> {
  return serializeWorkflowYaml(parseWorkflowDocumentV1(document));
}

/** Copy one authored block as it appears in a Workflow's blocks list. */
export async function serializeWorkflowBlockYamlV1(block: WorkflowBlock): Promise<string> {
  return serializeWorkflowYaml([block]);
}
