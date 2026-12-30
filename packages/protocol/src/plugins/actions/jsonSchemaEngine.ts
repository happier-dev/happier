import { Ajv, _ } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import formatsImport, { type FormatsPlugin } from 'ajv-formats';

import { isJsonSchemaByteFormat, protocolJsonSchemaKeywords, SUPPORTED_PLUGIN_JSON_SCHEMA_FORMATS, type ProtocolJsonSchemaDialect } from './jsonSchemaKeywords.js';
import type { PluginJsonSchemaValidator } from './protocolComposableSchema.js';

// ajv-formats publishes a callable CommonJS export with an identical .default.
// NodeNext describes the namespace while bundlers describe the callable value.
function resolveFormatsPlugin(imported: FormatsPlugin | Readonly<{ default: FormatsPlugin }>): FormatsPlugin {
  return typeof imported === 'function' ? imported : imported.default;
}

const addFormats = resolveFormatsPlugin(formatsImport);
const DRAFT_2020_12_META_SCHEMA_ID = 'https://json-schema.org/draft/2020-12/schema';

type Draft2020MetaValidator = Readonly<{
  ajv: Ajv2020;
  validateDefaultMeta: NonNullable<ReturnType<Ajv2020['getSchema']>>;
}>;

let draft2020MetaValidator: Draft2020MetaValidator | undefined;

function getDraft2020MetaValidator(): Draft2020MetaValidator {
  if (draft2020MetaValidator) return draft2020MetaValidator;
  const ajv = new Ajv2020({
    allErrors: true,
    ownProperties: true,
    strict: false,
    code: { optimize: false },
    strictSchema: true,
    validateSchema: true,
  });
  addFormats(ajv, [...SUPPORTED_PLUGIN_JSON_SCHEMA_FORMATS]);
  ajv.addFormat('byte', { type: 'string', validate: isJsonSchemaByteFormat });
  const validateDefaultMeta = ajv.getSchema(DRAFT_2020_12_META_SCHEMA_ID);
  if (!validateDefaultMeta) {
    throw new Error(`Meta-schema not available: ${DRAFT_2020_12_META_SCHEMA_ID}`);
  }
  draft2020MetaValidator = { ajv, validateDefaultMeta };
  return draft2020MetaValidator;
}

function validateDraft2020Schema(schema: object): void {
  const { ajv, validateDefaultMeta } = getDraft2020MetaValidator();
  try {
    const explicitMeta = (schema as Readonly<{ $schema?: unknown }>).$schema;
    if (explicitMeta !== undefined && explicitMeta !== DRAFT_2020_12_META_SCHEMA_ID) {
      ajv.validateSchema(schema, true);
      return;
    }
    if (!validateDefaultMeta(schema)) {
      throw new Error(`schema is invalid: ${ajv.errorsText(validateDefaultMeta.errors)}`);
    }
  } finally {
    validateDefaultMeta.errors = null;
    ajv.errors = null;
  }
}

export function compileJsonSchemaEngine(schema: object, dialect: ProtocolJsonSchemaDialect, inlineRefs: boolean): PluginJsonSchemaValidator {
  if (dialect === 'draft-2020-12') {
    validateDraft2020Schema(schema);
  }
  const options = {
    allErrors: true, ownProperties: true, strict: false, inlineRefs,
    // Preserve the cold Action compilation budget and the dialect's admission.
    code: { optimize: false },
    strictSchema: dialect === 'draft-2020-12',
    validateSchema: false,
    ...(dialect === 'draft-2020-12' ? { meta: false } : {}),
  };
  const ajv = dialect === 'draft-2020-12' ? new Ajv2020(options) : new Ajv(options);
  addFormats(ajv, [...SUPPORTED_PLUGIN_JSON_SCHEMA_FORMATS]);
  ajv.addFormat('byte', { type: 'string', validate: isJsonSchemaByteFormat });

  const { enum: enumKeyword, const: constKeyword, uniqueItems, ...constraints } = protocolJsonSchemaKeywords;
  ajv.removeKeyword('enum');
  ajv.addKeyword({
    keyword: 'enum',
    compile: enumKeyword.compile,
    errors: false,
    error: {
      message: 'must be equal to one of the allowed values',
      params: ({ schemaCode }) => _`{allowedValues: ${schemaCode}}`,
    },
  });
  ajv.removeKeyword('const');
  ajv.addKeyword({
    keyword: 'const',
    validate: constKeyword.validate,
    errors: false,
    error: {
      message: 'must be equal to constant',
      params: ({ schemaCode }) => _`{allowedValue: ${schemaCode}}`,
    },
  });
  ajv.removeKeyword('uniqueItems');
  ajv.addKeyword({
    keyword: 'uniqueItems',
    type: uniqueItems.type,
    schemaType: uniqueItems.schemaType,
    validate: uniqueItems.validate,
    errors: false,
  });
  for (const [keyword, definition] of Object.entries(constraints)) {
    ajv.addKeyword({ keyword, ...definition, errors: false });
  }
  return ajv.compile(schema);
}
