/** Shared executable JSON Schema semantics; dialect admission belongs to each contract owner. */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

import { compileJsonSchemaEngine } from '#protocol-json-schema-engine';
import { forEachJsonSchemaChild, jsonSchemaContainsReference } from '../../actions/actionInputJsonSchema.js';
import { isNormalizedPluginJsonSchema, type PluginJsonSchemaV2 } from '../contributions/jsonSchema.js';
import { normalizePluginJsonSchema, type PluginJsonSchemaValidator } from './protocolComposableSchema.js';
import type { ProtocolJsonSchemaDialect } from './jsonSchemaKeywords.js';
import { compactPluginJsonSchemaV2 } from './compactPluginJsonSchema.js';
import { createWeakContentMap } from './weakContentMap.js';

function separateOptionalPropertySchemas(schema: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  if (schema.type !== 'object' || schema.additionalProperties !== false || !schema.properties) return schema;
  const required = new Set(schema.required);
  const definitions: Record<string, PluginJsonSchemaV2> = {};
  const definitionByProperty = new Map<string, string>();
  const properties = Object.fromEntries(Object.entries(schema.properties).map(([key, property], index) => {
    if (required.has(key)) return [key, property];
    let hasChild = false;
    forEachJsonSchemaChild(property, child => { if (typeof child === 'object' && child !== null) hasChild = true; });
    if (!hasChild) return [key, property];
    const definition = `property:${index}`;
    definitions[definition] = property;
    definitionByProperty.set(key, definition);
    return [key, { $ref: `#/definitions/${definition}` }];
  }));
  if (definitionByProperty.size === 0) return schema;
  // The isolated optional schemas compile as separate functions. The initial
  // Action compiles no unused recovery code into the function it runs: a large
  // enough body exceeds the call stack and refuses every input.
  const separated = { ...schema, properties, definitions: { ...schema.definitions, ...definitions } };
  if (!jsonSchemaContainsReference(schema)) return separated;
  // Pointers into a moved property follow it to its definition.
  const moved = structuredClone(separated);
  const followMovedProperty = (node: unknown): void => {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) return;
    const child = node as { $ref?: string };
    if (typeof child.$ref === 'string') {
      const [root, keyword, property, ...rest] = child.$ref.split('/');
      const definition = root === '#' && keyword === 'properties' && property !== undefined
        ? definitionByProperty.get(decodeURIComponent(property).replace(/~1/g, '/').replace(/~0/g, '~')) : undefined;
      if (definition !== undefined) child.$ref = ['#', 'definitions', definition, ...rest].join('/');
    }
    forEachJsonSchemaChild(child, followMovedProperty);
  };
  followMovedProperty(moved);
  return moved;
}

// Reuse validators for admitted immutable schema identities. Each new identity
// owns its AJV scope: removeSchema() clears AJV's cache, but its generated-code
// scope still retains schemas and validators until the entire engine retires.
const compiledSchemas = {
  'draft-07': new WeakMap<object, PluginJsonSchemaValidator>(),
  'draft-07-action-input': new WeakMap<object, PluginJsonSchemaValidator>(),
  'draft-2020-12': new WeakMap<object, PluginJsonSchemaValidator>(),
};
// Normalization and declaration parsing hand over a fresh object for the same
// schema, so equal content also shares a validator while any identity keeps it
// alive. Keyed by a fixed-size SHA-256 digest (never the full serialized schema
// text) and held weakly so retired engines and their keys are collectable.
const compiledContents = {
  'draft-07': createWeakContentMap<PluginJsonSchemaValidator>(),
  'draft-07-action-input': createWeakContentMap<PluginJsonSchemaValidator>(),
  'draft-2020-12': createWeakContentMap<PluginJsonSchemaValidator>(),
};

export function compileProtocolJsonSchema(
  jsonSchema: object,
  dialect: ProtocolJsonSchemaDialect,
  prepareSchema?: (schema: object) => object,
): PluginJsonSchemaValidator {
  return compileSchema(jsonSchema, dialect, prepareSchema);
}

/** Compaction can relocate error paths. Action input admission consumes only the validation verdict. */
export function compilePluginActionInputJsonSchema(jsonSchema: object): PluginJsonSchemaValidator {
  return compileSchema(normalizePluginJsonSchema(jsonSchema), 'draft-07-action-input');
}

function compileSchema(
  jsonSchema: object,
  mode: ProtocolJsonSchemaDialect | 'draft-07-action-input',
  prepareSchema?: (schema: object) => object,
): PluginJsonSchemaValidator {
  const validators = compiledSchemas[mode];
  const existing = validators.get(jsonSchema);
  if (existing) return existing;
  const compact = mode === 'draft-07-action-input';
  const dialect = compact ? 'draft-07' : mode;
  const schema = prepareSchema ? prepareSchema(jsonSchema) : jsonSchema;
  const separated = dialect === 'draft-07' && isNormalizedPluginJsonSchema(schema)
    ? separateOptionalPropertySchemas(schema)
    : schema;
  const contentDigest = bytesToHex(sha256(utf8ToBytes(JSON.stringify(separated) ?? '')));
  const contents = compiledContents[mode];
  let validate = contents.get(contentDigest);
  if (!validate) {
    const engineSchema = compact && separated !== schema ? compactPluginJsonSchemaV2(separated) : separated;
    validate = compileJsonSchemaEngine(engineSchema, dialect, separated === schema);
    contents.set(contentDigest, validate);
  }
  validators.set(jsonSchema, validate);
  return validate;
}
