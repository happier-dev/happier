import type { FormatName } from 'ajv-formats';
import { containsEquivalentPluginJsonValue, hasUniquePluginJsonValues, pluginJsonValuesEqual, scalarPluginJsonValueKey } from '../contributions/jsonSchemaValues.js';
import { assertStrictPluginJsonValue, measurePluginJsonUtf8Bytes, measureSerializedValidatedStrictPluginJsonUtf8Bytes } from '../contributions/strictJsonValue.js';
import { HAPPIER_LENGTH_MULTIPLE_OF_KEYWORD, HAPPIER_MAX_SERIALIZED_UTF8_BYTES_KEYWORD, HAPPIER_MAX_UTF8_BYTES_KEYWORD, HAPPIER_VALUE_CONSTRAINTS_KEYWORD, type PluginJsonSchemaValidator } from './protocolComposableSchema.js';
import { isProtocolValueConstraints, satisfiesProtocolValueConstraints } from './protocolValueConstraints.js';
import { readPaddedBase64DecodedLength } from '../../crypto/base64.js';

export type ProtocolJsonSchemaDialect = 'draft-07' | 'draft-2020-12';

export const SUPPORTED_PLUGIN_JSON_SCHEMA_FORMATS = Object.freeze([
  'date-time',
  'time',
  'date',
  'duration',
  'uri',
  'uri-reference',
  'uri-template',
  'url',
  'email',
  'hostname',
  'ipv4',
  'ipv6',
  'regex',
  'uuid',
  'json-pointer',
  'relative-json-pointer',
] satisfies readonly FormatName[]);

function createPluginJsonEnumValidator(allowed: readonly unknown[]): PluginJsonSchemaValidator {
  const allowedScalars = new Set<string>();
  const allowedCompounds: unknown[] = [];
  for (const candidate of allowed) {
    const scalarKey = scalarPluginJsonValueKey(candidate);
    if (scalarKey !== undefined) {
      allowedScalars.add(scalarKey);
    } else {
      allowedCompounds.push(candidate);
    }
  }
  return (value: unknown) => {
    const scalarKey = scalarPluginJsonValueKey(value);
    return scalarKey === undefined
      ? containsEquivalentPluginJsonValue(allowedCompounds, value)
      : allowedScalars.has(scalarKey);
  };
}

function readByteLimitKeywordValue(keyword: string, maximum: unknown): number {
  if (typeof maximum !== 'number' || !Number.isSafeInteger(maximum) || maximum < 1) {
    throw new Error(`Plugin JSON Schema ${keyword} must be a positive safe integer`);
  }
  return maximum;
}

export function isJsonSchemaByteFormat(value: string): boolean {
  // The repeated-group byte regexp in ajv-formats refuses large valid input in Bun.
  return readPaddedBase64DecodedLength(value) !== null;
}

export const protocolJsonSchemaKeywords = {
  enum: {
    compile(allowed: unknown): PluginJsonSchemaValidator {
      if (!Array.isArray(allowed) || allowed.length === 0) {
        throw new Error('Plugin JSON Schema enum must contain at least one value');
      }
      if (!hasUniquePluginJsonValues(allowed)) {
        throw new Error('Plugin JSON Schema enum values must be unique');
      }
      return createPluginJsonEnumValidator(allowed);
    },
  },
  const: {
    validate: pluginJsonValuesEqual,
  },
  uniqueItems: {
    type: 'array',
    schemaType: 'boolean',
    validate: (enabled: unknown, value: unknown) => enabled !== true || (Array.isArray(value) && hasUniquePluginJsonValues(value)),
  },
  [HAPPIER_LENGTH_MULTIPLE_OF_KEYWORD]: {
    type: 'string',
    schemaType: 'number',
    compile(multiple: unknown): PluginJsonSchemaValidator {
      const lengthMultiple = readByteLimitKeywordValue(HAPPIER_LENGTH_MULTIPLE_OF_KEYWORD, multiple);
      return value => {
        if (typeof value !== 'string') return false;
        let length = 0;
        for (const _character of value) length += 1;
        return length % lengthMultiple === 0;
      };
    },
  },
  [HAPPIER_VALUE_CONSTRAINTS_KEYWORD]: {
    schemaType: 'array',
    compile(constraints: unknown): PluginJsonSchemaValidator {
      if (!isProtocolValueConstraints(constraints)) throw new Error('Invalid declarative protocol value constraints');
      return value => satisfiesProtocolValueConstraints(value, constraints);
    },
  },
  [HAPPIER_MAX_UTF8_BYTES_KEYWORD]: {
    type: 'string',
    schemaType: 'number',
    compile(maximum: unknown): PluginJsonSchemaValidator {
      const maximumBytes = readByteLimitKeywordValue(HAPPIER_MAX_UTF8_BYTES_KEYWORD, maximum);
      return value => {
        try {
          return typeof value === 'string' && measurePluginJsonUtf8Bytes(value, 'value') <= maximumBytes;
        } catch {
          return false;
        }
      };
    },
  },
  [HAPPIER_MAX_SERIALIZED_UTF8_BYTES_KEYWORD]: {
    schemaType: 'number',
    compile(maximum: unknown): PluginJsonSchemaValidator {
      const maximumBytes = readByteLimitKeywordValue(HAPPIER_MAX_SERIALIZED_UTF8_BYTES_KEYWORD, maximum);
      return value => {
        try {
          assertStrictPluginJsonValue(value, 'value');
          return measureSerializedValidatedStrictPluginJsonUtf8Bytes(value, 'value', maximumBytes) <= maximumBytes;
        } catch {
          return false;
        }
      };
    },
  },
} as const;
