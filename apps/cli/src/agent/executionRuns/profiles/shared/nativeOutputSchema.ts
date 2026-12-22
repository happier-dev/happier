import { forEachJsonSchemaChild, type JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { normalizePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';

/** Native strict-output contracts encode absent optional properties as null. */
function closeNativeOutputSchema(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const schema = value as Record<string, unknown>;
  const properties = schema.properties;
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    const fields = properties as Record<string, unknown>;
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    for (const [key, field] of Object.entries(fields)) {
      if (!required.has(key)) fields[key] = { anyOf: [field, { type: 'null' }] };
    }
    schema.required = Object.keys(fields);
    schema.additionalProperties = false;
  }
  forEachJsonSchemaChild(schema, closeNativeOutputSchema);
}

export function buildClosedNativeOutputSchema(portableSchema: JsonSchemaObject) {
  // The canonical projection is immutable and is shared with the model-output reader.
  const schema = structuredClone(portableSchema);
  closeNativeOutputSchema(schema);
  return normalizePluginJsonSchema(schema);
}

/** Decode the native null marker only at optional fields in the model's actual contract. */
export function decodeNativeOutputOptionalNulls(value: unknown, schema: JsonSchemaObject): unknown {
  if (Array.isArray(value) && isRecord(schema.items)) {
    const itemSchema = schema.items;
    return value.map(item => decodeNativeOutputOptionalNulls(item, itemSchema));
  }
  if (!isRecord(value) || !isRecord(schema.properties)) return value;
  const fields = schema.properties;
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.fromEntries(Object.entries(value).flatMap(([key, field]) => {
    const fieldSchema = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (!isRecord(fieldSchema)) return [[key, field]];
    if (field === null && !required.includes(key)) return [];
    return [[key, decodeNativeOutputOptionalNulls(field, fieldSchema)]];
  }));
}
