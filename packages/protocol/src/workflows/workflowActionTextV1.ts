import { lazyZodSchema } from '../lazyZodSchema.js';
import { isUrlJsonSchemaFormat } from '../actions/actionInputJsonSchema.js';
import { z } from '../zodRuntimePolicy.js';
import {
  StrictJsonValueSchema,
  type JsonValue,
} from '../json/strictJsonValue.js';
import {
  MENTION_BOUNDS,
  MENTION_KIND_V1,
  MentionRefV1Schema,
  buildMentionRefForKindV1,
} from '../runtime/input/mentionRefV1.js';
import {
  formatInlineReferenceTokenV1,
  scanInlineReferenceTokensV1,
} from '../runtime/input/inlineReferenceTokenV1.js';
import { readWorkflowStepInputIndexV1 } from './workflowComposerDocumentV1.js';
import type {
  WorkflowActionFieldBindingV1,
  WorkflowActionValueReferenceV1,
} from './workflowV1.js';

/**
 * The text of one Action field with workflow values inside it. It is the same
 * Composer document a prompt step saves: literal text holding inline reference
 * tokens, each bound by a `workflowInput` record to an index of the binding's
 * `input` list.
 */
export const WorkflowActionTextDocumentV1Schema = lazyZodSchema(() =>
  z.strictObject({
    text: z.string(),
    references: z._default(
      z
        .array(MentionRefV1Schema)
        .check(z.maxLength(MENTION_BOUNDS.maxPerMessage)),
      [],
    ),
  }),
);
export type WorkflowActionTextDocumentV1 = z.infer<
  typeof WorkflowActionTextDocumentV1Schema
>;
export type WorkflowActionTextBindingV1 = Extract<
  WorkflowActionFieldBindingV1,
  { kind: 'text' }
>;

/** How a field's declared type reads an inserted value. Shell text is never substituted (literal-only fields). */
export type WorkflowActionTextEncodingV1 = 'plain' | 'url' | 'json';

type BoundToken = Readonly<{
  start: number;
  end: number;
  label: string;
  index: number;
}>;

/** Tokens in text order whose exact text a `workflowInput` record binds; other token text stays literal. */
function readBoundTokens(document: WorkflowActionTextDocumentV1): BoundToken[] {
  const indexByToken = new Map<string, number>();
  for (const mention of document.references) {
    if (mention.kind !== MENTION_KIND_V1.workflowInput) continue;
    const index = readWorkflowStepInputIndexV1(mention.ref);
    if (index !== null && !indexByToken.has(mention.token))
      indexByToken.set(mention.token, index);
  }
  return scanInlineReferenceTokensV1(document.text).flatMap((token) => {
    const index = indexByToken.get(document.text.slice(token.start, token.end));
    return index === undefined
      ? []
      : [{ start: token.start, end: token.end, label: token.label, index }];
  });
}

/** The binding indexes the text actually uses; only these are resolved at run time. */
export function listWorkflowActionTextInputIndexesV1(
  document: WorkflowActionTextDocumentV1,
): number[] {
  return [...new Set(readBoundTokens(document).map((token) => token.index))];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const JSON_SOURCE_TYPES = new Set([
  'object',
  'array',
  'number',
  'integer',
  'boolean',
]);

/**
 * The one encoding decision, from the field's declared JSON Schema: a URL
 * string (the same `uri`/`url` formats the field hint presents as a URL)
 * percent-encodes each value, a declared non-string type or union of object
 * variants reads the text as JSON source, and everything else is plain text.
 */
export function readWorkflowActionFieldTextEncodingV1(inputSchema: unknown, field: string): WorkflowActionTextEncodingV1 {
  if (!isRecord(inputSchema)) return 'plain';
  const properties = inputSchema.properties;
  if (isRecord(properties) && Object.hasOwn(properties, field)) {
    return readDeclaredFieldEncoding(inputSchema, properties[field]);
  }
  // An authored input may be one variant of a closed Action contract that also
  // accepts prepared inputs. Only the variants admitting this field can encode it.
  const variants = inputSchema.anyOf ?? inputSchema.oneOf;
  if (!Array.isArray(variants)) return 'plain';
  const encodings = new Set<WorkflowActionTextEncodingV1>();
  for (const candidate of variants) {
    const variant = readLocalSchemaNode(inputSchema, candidate);
    if (variant?.type !== 'object' || variant.additionalProperties !== false) return 'plain';
    if (isRecord(variant.properties) && Object.hasOwn(variant.properties, field)) {
      encodings.add(readDeclaredFieldEncoding(inputSchema, variant.properties[field]));
    }
  }
  return encodings.size === 1 ? [...encodings][0]! : 'plain';
}

function readDeclaredFieldEncoding(root: Readonly<Record<string, unknown>>, declaration: unknown): WorkflowActionTextEncodingV1 {
  const node = readLocalSchemaNode(root, declaration);
  if (!node) return 'plain';
  if (node.type === 'string') return isUrlJsonSchemaFormat(node.format) ? 'url' : 'plain';
  if (typeof node.type === 'string') return JSON_SOURCE_TYPES.has(node.type) ? 'json' : 'plain';
  return declaresOnlyObjects(root, declaration, new Set()) ? 'json' : 'plain';
}

/** A union can group other unions, including through shared schema references. */
function declaresOnlyObjects(root: Readonly<Record<string, unknown>>, declaration: unknown, ancestors: Set<unknown>): boolean {
  if (ancestors.has(declaration)) return false;
  const node = readLocalSchemaNode(root, declaration);
  if (typeof node?.type === 'string') return node.type === 'object';
  const variants = node?.anyOf ?? node?.oneOf;
  if (!Array.isArray(variants) || variants.length === 0) return false;
  ancestors.add(declaration);
  const objectVariants = variants.every(variant => declaresOnlyObjects(root, variant, ancestors));
  ancestors.delete(declaration);
  return objectVariants;
}

/** Frozen contracts share subschemas through local `#/definitions` or `#/$defs` pointers; sibling keywords still apply. */
function readLocalSchemaNode(root: Readonly<Record<string, unknown>>, value: unknown): Readonly<Record<string, unknown>> | null {
  let node = isRecord(value) ? value : null;
  const seen = new Set<string>();
  while (node && typeof node.$ref === 'string') {
    const match = /^#\/(definitions|\$defs)\/([^/]+)$/.exec(node.$ref);
    if (!match || seen.has(node.$ref)) return null;
    seen.add(node.$ref);
    const definitions = root[match[1]!];
    const target = isRecord(definitions) ? definitions[decodeURIComponent(match[2]!)] : undefined;
    if (!isRecord(target)) return null;
    const { $ref: _ref, ...siblings } = node;
    node = { ...target, ...siblings };
  }
  return node;
}

function encodeValue(
  value: JsonValue | undefined,
  encoding: WorkflowActionTextEncodingV1,
): string {
  if (value === undefined) return '';
  if (encoding === 'json') return JSON.stringify(value);
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return encoding === 'url' ? encodeURIComponent(text) : text;
}

/** Substitutes each bound token with its value; a JSON field's result must parse as JSON. */
export function renderWorkflowActionTextV1(
  document: WorkflowActionTextDocumentV1,
  encoding: WorkflowActionTextEncodingV1,
  valueAt: (index: number) => JsonValue | undefined,
): Readonly<{ ok: true; value: JsonValue }> | Readonly<{ ok: false }> {
  let text = '';
  let cursor = 0;
  for (const token of readBoundTokens(document)) {
    text +=
      document.text.slice(cursor, token.start) +
      encodeValue(valueAt(token.index), encoding);
    cursor = token.end;
  }
  text += document.text.slice(cursor);
  if (encoding !== 'json') return { ok: true, value: text };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const value = StrictJsonValueSchema.safeParse(parsed);
  return value.success ? { ok: true, value: value.data } : { ok: false };
}

/** Whether a local text field includes literal material after binding its references. */
export function hasFixedWorkflowActionTextV1(binding: WorkflowActionTextBindingV1): boolean {
  const tokens = readBoundTokens(binding.document);
  return tokens.reduce((length, token) => length + token.end - token.start, 0) !== binding.document.text.length
    || tokens.some(token => binding.input[token.index]?.kind === 'literal');
}

/** Map the literal JSON in a structured Action editor while retaining its dynamic values. */
export function mapWorkflowActionJsonTextLiteralsV1(
  binding: WorkflowActionTextBindingV1,
  map: (value: JsonValue, isReference: (value: JsonValue) => boolean) => JsonValue | undefined,
  serializeForPublication: boolean,
): WorkflowActionFieldBindingV1 | undefined {
  const valueAt = (index: number) => {
    const value = binding.input[index];
    return value?.kind === 'literal' ? value.value : undefined;
  };
  const literal = renderWorkflowActionTextV1(binding.document, 'json', index => valueAt(index) ?? null);
  if (!literal.ok) return serializeForPublication ? undefined : binding;
  const tokens = new Map(readBoundTokens(binding.document).filter(token => valueAt(token.index) === undefined)
    .map(token => [token.index, token]));
  const literalJson = JSON.stringify(literal.value);
  let placeholder = '__workflowValue';
  while (literalJson.includes(placeholder)) placeholder += '_';
  const references = new Map([...tokens].map(([index, token]) => [
    `${placeholder}${index}__`, binding.document.text.slice(token.start, token.end),
  ]));
  const parsed = renderWorkflowActionTextV1(binding.document, 'json', index => tokens.has(index) ? `${placeholder}${index}__` : valueAt(index));
  if (!parsed.ok) return serializeForPublication ? undefined : binding;
  const value = map(parsed.value, value => typeof value === 'string' && references.has(value));
  if (value === undefined) return undefined;
  if (value === parsed.value && !serializeForPublication) return binding;
  // Public text represents the effective JSON, including when a duplicate key shadowed an earlier value.
  const projectedJson = JSON.stringify(value);
  const text = projectedJson.replace(new RegExp(`"(${placeholder}\\d+__)"`, 'gu'), (encoded, marker: string) => references.get(marker) ?? encoded);
  if (text === projectedJson) return { kind: 'literal', value };
  return normalizeWorkflowActionTextBindingV1({ ...binding, document: { ...binding.document, text } });
}

/**
 * The narrowest binding for an edited field: no value inside is a literal, a
 * lone value is that whole value (keeping its type), and otherwise the text
 * keeps only the values it uses, numbered in order of first use. A token that
 * addresses no binding is an invalid draft that validation names, so it is
 * returned unchanged.
 */
export function normalizeWorkflowActionTextBindingV1(
  binding: WorkflowActionTextBindingV1,
): WorkflowActionFieldBindingV1 {
  const tokens = readBoundTokens(binding.document);
  if (tokens.length === 0)
    return { kind: 'literal', value: binding.document.text };
  if (tokens.some((token) => token.index >= binding.input.length))
    return binding;
  const only = tokens.length === 1 ? tokens[0]! : null;
  if (only && only.start === 0 && only.end === binding.document.text.length)
    return binding.input[only.index]!;
  const renumbered = new Map<number, number>();
  const input: WorkflowActionValueReferenceV1[] = [];
  const references: WorkflowActionTextDocumentV1['references'] = [];
  let text = '';
  let cursor = 0;
  for (const token of tokens) {
    let index = renumbered.get(token.index);
    if (index === undefined) {
      index = input.length;
      renumbered.set(token.index, index);
      input.push(binding.input[token.index]!);
    }
    const ref = buildMentionRefForKindV1(
      MENTION_KIND_V1.workflowInput,
      String(index),
    );
    const formatted = formatInlineReferenceTokenV1({ label: token.label, ref });
    if (!references.some((mention) => mention.token === formatted)) {
      references.push({
        kind: MENTION_KIND_V1.workflowInput,
        ref,
        label: token.label,
        token: formatted,
      });
    }
    text += binding.document.text.slice(cursor, token.start) + formatted;
    cursor = token.end;
  }
  text += binding.document.text.slice(cursor);
  return { kind: 'text', document: { text, references }, input };
}

/** Every value reference one Action field reads, whatever shape binds it. */
export function listWorkflowActionFieldReferencesV1(
  binding: WorkflowActionFieldBindingV1,
): readonly WorkflowActionValueReferenceV1[] {
  switch (binding.kind) {
    case 'list':
      return binding.items;
    case 'object':
      return Object.values(binding.fields);
    case 'text':
      return binding.input;
    default:
      return [binding];
  }
}

/** Rewrites every value reference of one Action field, keeping its shape. */
export function mapWorkflowActionFieldReferencesV1(
  binding: WorkflowActionFieldBindingV1,
  map: (
    reference: WorkflowActionValueReferenceV1,
  ) => WorkflowActionValueReferenceV1,
): WorkflowActionFieldBindingV1 {
  switch (binding.kind) {
    case 'list':
      return { ...binding, items: binding.items.map(map) };
    case 'object':
      return {
        ...binding,
        fields: Object.fromEntries(
          Object.entries(binding.fields).map(([field, item]) => [
            field,
            map(item),
          ]),
        ),
      };
    case 'text':
      return { ...binding, input: binding.input.map(map) };
    default:
      return map(binding);
  }
}
