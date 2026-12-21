import type { ErrorObject, Format } from 'ajv';
import nativeMetaSchema from 'ajv/dist/refs/json-schema-2020-12/schema.json' with { type: 'json' };
import nativeApplicator from 'ajv/dist/refs/json-schema-2020-12/meta/applicator.json' with { type: 'json' };
import nativeContent from 'ajv/dist/refs/json-schema-2020-12/meta/content.json' with { type: 'json' };
import nativeCore from 'ajv/dist/refs/json-schema-2020-12/meta/core.json' with { type: 'json' };
import nativeFormat from 'ajv/dist/refs/json-schema-2020-12/meta/format-annotation.json' with { type: 'json' };
import nativeMetadata from 'ajv/dist/refs/json-schema-2020-12/meta/meta-data.json' with { type: 'json' };
import nativeUnevaluated from 'ajv/dist/refs/json-schema-2020-12/meta/unevaluated.json' with { type: 'json' };
import nativeValidation from 'ajv/dist/refs/json-schema-2020-12/meta/validation.json' with { type: 'json' };
import { fullFormats } from 'ajv-formats/dist/formats.js';
import {
  compileSchema, draft07, draft2020, extendDraft, isJsonError, sanitizeErrors, settings,
  type Draft, type JsonError, type JsonSchema, type JsonSchemaValidator, type Keyword, type SchemaNode,
} from 'json-schema-library';

import { forEachJsonSchemaChild } from '../../actions/actionInputJsonSchema.js';
import { isJsonSchemaByteFormat, protocolJsonSchemaKeywords, SUPPORTED_PLUGIN_JSON_SCHEMA_FORMATS, type ProtocolJsonSchemaDialect } from './jsonSchemaKeywords.js';
import type { PluginJsonSchemaValidator } from './protocolComposableSchema.js';

// Protocol validation includes every own JSON property, including Mongo-style IDs.
settings.propertyBlacklist = [];

const nativeVocabularies = [
  nativeApplicator, nativeContent, nativeCore, nativeFormat, nativeMetadata, nativeUnevaluated, nativeValidation,
];
const nativeKeywords = new Set([
  ...[nativeMetaSchema, ...nativeVocabularies].flatMap(meta => Object.keys(meta.properties)),
  ...Object.keys(protocolJsonSchemaKeywords),
]);
let nativeSchemaValidator: SchemaNode | undefined;

function getNativeSchemaValidator(): SchemaNode {
  if (nativeSchemaValidator) return nativeSchemaValidator;
  const root = compileSchema(nativeMetaSchema, { drafts: [draft2020], throwOnInvalidRef: true });
  for (const vocabulary of nativeVocabularies) root.addRemoteSchema(vocabulary.$id, vocabulary);
  nativeSchemaValidator = root;
  return root;
}

function synchronousStringFormat(format: Format): (value: string) => boolean {
  if (format === true) return () => true;
  if (typeof format === 'string') format = new RegExp(format);
  if (format instanceof RegExp) return value => format.test(value);
  if (typeof format === 'function') return format;
  if (format.type === 'number' || format.async === true) throw new Error('Unsupported JSON Schema format validator');
  return synchronousStringFormat(format.validate as Format);
}

const formats: Draft['formats'] = Object.create(null);
for (const name of SUPPORTED_PLUGIN_JSON_SCHEMA_FORMATS) {
  const validate = synchronousStringFormat(fullFormats[name]);
  formats[name] = ({ node, data, pointer }) => {
    if (typeof data === 'string' && !validate(data)) {
      return node.createError('invalid-data-error', { schema: node.schema, pointer, value: data });
    }
  };
}
formats.byte = ({ node, data, pointer }) => {
  if (typeof data === 'string' && !isJsonSchemaByteFormat(data)) {
    return node.createError('invalid-data-error', { schema: node.schema, pointer, value: data });
  }
};

const portableKeywords: Keyword[] = Object.entries(protocolJsonSchemaKeywords).map(([keyword, definition]) => ({
  id: keyword,
  keyword,
  parse(node) {
    if (!Object.hasOwn(node.schema, keyword)) return;
    const expected = node.schema[keyword];
    if ('schemaType' in definition && (definition.schemaType === 'array' ? !Array.isArray(expected) : typeof expected !== definition.schemaType)) {
      throw new Error(`Invalid JSON Schema keyword: ${keyword}`);
    }
    const validate = 'compile' in definition ? definition.compile(expected) : (value: unknown) => definition.validate(expected, value);
    const type = 'type' in definition ? definition.type : undefined;
    // Each keyword owns its own closure. A schema node can carry several assertions.
    node.validators.push(({ node: current, data, pointer }) => {
      if ((type === 'string' && typeof data !== 'string') || (type === 'array' && !Array.isArray(data)) || validate(data)) return;
      const error = current.createError('invalid-data-error', { schema: current.schema, pointer, value: data });
      recordError(error, keyword, current.schemaLocation);
      return error;
    });
  },
}));

const diagnostics = new WeakMap<JsonError, ErrorObject>();

function toInstancePath(pointer: string): string {
  return pointer.startsWith('#') ? decodeURIComponent(pointer.slice(1)) : pointer;
}

function recordError(error: JsonError, keyword: string, schemaLocation: string): void {
  if (diagnostics.has(error)) return;
  const { pointer, key, property } = error.data;
  if (error.code === 'no-additional-properties-error') {
    // The interpreter points at the field itself, including when patternProperties detects it.
    // The shared issue projector expects the parent pointer and the unescaped field name.
    diagnostics.set(error, {
      keyword: 'additionalProperties',
      schemaPath: `${schemaLocation}/additionalProperties`,
      instancePath: toInstancePath(pointer.slice(0, pointer.lastIndexOf('/'))),
      params: { additionalProperty: property ?? key },
      message: 'must NOT have additional properties',
    });
    return;
  }
  diagnostics.set(error, {
    keyword,
    schemaPath: `${schemaLocation}/${keyword}`,
    instancePath: toInstancePath(pointer),
    params: keyword === 'required' && typeof key === 'string' ? { missingProperty: key } : {},
    message: `must satisfy ${keyword}`,
  });
}

function trackKeyword(keyword: Keyword): Keyword {
  const validate = keyword.validate;
  if (!validate) return keyword;
  const validateAndTrack: JsonSchemaValidator = options => {
    const results = sanitizeErrors(validate(options));
    for (const result of results) {
      if (isJsonError(result)) recordError(result, keyword.keyword, options.node.schemaLocation);
    }
    return results;
  };
  return { ...keyword, validate: validateAndTrack };
}

function browserDraft(base: Draft): Draft {
  const keywords = base.keywords.map(keyword => {
    if (keyword.keyword === 'multipleOf') {
      return { ...keyword, validate: (({ node, pointer, data }) => {
        if (typeof data !== 'number') return;
        const multipleOf = node.schema.multipleOf as number;
        const quotient = data / multipleOf;
        // Match AJV's default division-based multipleOf behavior.
        if (quotient !== parseInt(String(quotient), 10)) {
          return node.createError('multiple-of-error', { schema: node.schema, pointer, value: data, multipleOf });
        }
      }) satisfies JsonSchemaValidator };
    }
    return keyword;
  });
  const draft = extendDraft({ ...base, keywords }, { keywords: portableKeywords });
  return { ...draft, keywords: draft.keywords.map(trackKeyword), formats };
}

const browserDrafts = {
  // The host's AJV Draft 7 evaluates sibling assertions alongside a reference.
  'draft-07': browserDraft({ ...draft07, version: 'latest' }),
  'draft-2020-12': browserDraft(draft2020),
};

function assertSupportedSchema(schema: object, dialect: ProtocolJsonSchemaDialect): void {
  function hasLocalTarget(reference: string): boolean {
    if (reference === '#') return true;
    if (!reference.startsWith('#/')) return false;
    let target: unknown = schema;
    for (const token of decodeURIComponent(reference.slice(2)).split('/')) {
      const field = token.replace(/~1/gu, '/').replace(/~0/gu, '~');
      if (target === null || typeof target !== 'object' || !Object.hasOwn(target, field)) return false;
      target = (target as Record<string, unknown>)[field];
    }
    return typeof target === 'boolean' || (target !== null && typeof target === 'object' && !Array.isArray(target));
  }
  function visit(value: unknown): void {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
    const node = value as JsonSchema;
    if (typeof node.$ref === 'string' && !hasLocalTarget(node.$ref)) {
      throw new Error('Unresolved document-local JSON Schema reference');
    }
    if (dialect === 'draft-2020-12') {
      if (Object.keys(node).some(keyword => !nativeKeywords.has(keyword))) {
        throw new Error('Unknown JSON Schema keyword');
      }
      if (typeof node.format === 'string' && !Object.hasOwn(formats, node.format)) {
        throw new Error('Unknown JSON Schema format');
      }
    }
    forEachJsonSchemaChild(node, visit);
  }
  visit(schema);
}

export function compileJsonSchemaEngine(schema: object, dialect: ProtocolJsonSchemaDialect): PluginJsonSchemaValidator {
  if (dialect === 'draft-2020-12' && !getNativeSchemaValidator().validate(schema).valid) {
    throw new Error('Invalid draft 2020-12 JSON Schema');
  }
  assertSupportedSchema(schema, dialect);
  const root = compileSchema(schema as JsonSchema, {
    drafts: [browserDrafts[dialect]],
    throwOnInvalidRef: true,
    throwOnInvalidSchema: true,
  });
  const validate: PluginJsonSchemaValidator & { errors: readonly ErrorObject[] } = (value: unknown) => {
    const result = root.validate(value);
    validate.errors = result.errors.map(error => diagnostics.get(error) ?? {
      keyword: 'false schema',
      schemaPath: '#',
      instancePath: toInstancePath(error.data.pointer),
      params: {},
      message: 'must match the schema',
    });
    return result.valid;
  };
  validate.errors = [];
  return validate;
}
