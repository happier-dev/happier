import type { PluginJsonSchemaV2 } from '@happier-dev/plugin-sdk/actions';

export const CONVERSATION_BINDING_BATCH_READ_INPUT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    bindingIds: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 256 },
      minItems: 1,
      maxItems: 100,
    },
  },
  required: ['bindingIds'],
  additionalProperties: false,
} satisfies PluginJsonSchemaV2;
