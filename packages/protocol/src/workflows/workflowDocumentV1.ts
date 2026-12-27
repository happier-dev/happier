import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

import type {
  WorkflowBlock,
  WorkflowDefinitionV1,
  WorkflowIngressContextV1,
  WorkflowValidationIssue,
} from './workflowV1.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';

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

/**
 * Canonical ingress-aware document owner. It classifies the wrapper, delegates
 * definition normalization to the one workflow validator, and never exposes a
 * recursive schema exception to a UI or CLI boundary.
 */
export function parseWorkflowDocumentIngressV1(
  value: unknown,
  context?: WorkflowIngressContextV1,
): WorkflowDocumentParseResultV1 {
  const envelope = WorkflowDocumentIngressEnvelopeV1Schema.safeParse(value);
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

  const validation = validateWorkflowDefinition(
    envelope.data.definition,
    context === undefined ? {} : { context },
  );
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

/** The packaged CLI's split chunk of this CommonJS package has only `default`. */
async function loadYaml() {
  const yaml = await import('yaml');
  return { ...yaml.default, ...yaml };
}

async function readYamlDocument(yaml: string): Promise<
  Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false; yamlLocation?: WorkflowDocumentYamlLocationV1 }>
> {
  const { LineCounter, parseDocument } = await loadYaml();
  try {
    const lineCounter = new LineCounter();
    const parsed = parseDocument(yaml, { strict: true, uniqueKeys: true, merge: false, lineCounter, prettyErrors: false });
    const diagnostic = parsed.errors[0] ?? parsed.warnings[0];
    if (diagnostic) {
      const { line, col: column } = lineCounter.linePos(diagnostic.pos[0]);
      return { ok: false,
        ...(line > 0 ? { yamlLocation: { line, column } } : {}) };
    }
    return { ok: true, value: parsed.toJS({ maxAliasCount: 0 }) };
  } catch {
    return { ok: false };
  }
}

/** Declarative YAML uses the same ingress as JSON, without aliases, custom tags or merges. */
export async function parseWorkflowDocumentYamlIngressV1(yaml: string, context?: WorkflowIngressContextV1): Promise<WorkflowDocumentParseResultV1> {
  const parsed = await readYamlDocument(yaml);
  if (parsed.ok) return parseWorkflowDocumentIngressV1(parsed.value, context);
  return { ...parsed, code: 'workflow_document_invalid_yaml', issues: [] };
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

async function serializeWorkflowYaml(value: unknown): Promise<string> {
  const { stringify } = await loadYaml();
  return stringify(value, { aliasDuplicateObjects: false });
}

/** Portable YAML is generated from the same validated document as JSON interchange. */
export async function serializeWorkflowDocumentYamlV1(document: unknown): Promise<string> {
  return serializeWorkflowYaml(parseWorkflowDocumentV1(document));
}

/** Copy one authored block as it appears in a Workflow's blocks list. */
export async function serializeWorkflowBlockYamlV1(block: WorkflowBlock): Promise<string> {
  return serializeWorkflowYaml([block]);
}
