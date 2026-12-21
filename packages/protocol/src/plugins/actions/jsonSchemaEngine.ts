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

export function compileJsonSchemaEngine(schema: object, dialect: ProtocolJsonSchemaDialect, inlineRefs: boolean): PluginJsonSchemaValidator {
  const options = {
    allErrors: true, ownProperties: true, strict: false, inlineRefs,
    // Preserve the cold Action compilation budget and the dialect's admission.
    code: { optimize: false },
    strictSchema: dialect === 'draft-2020-12',
    validateSchema: dialect === 'draft-2020-12',
  };
  const ajv = dialect === 'draft-2020-12' ? new Ajv2020(options) : new Ajv(options);
  addFormats(ajv, [...SUPPORTED_PLUGIN_JSON_SCHEMA_FORMATS]);
  ajv.addFormat('byte', { type: 'string', validate: isJsonSchemaByteFormat });
  // Compile the dialect's meta-schema before replacing value-equality keywords.
  if (dialect === 'draft-2020-12') ajv.getSchema('https://json-schema.org/draft/2020-12/schema');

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
