import { createElement as h, type ReactElement } from 'react';
import {
  Button,
  Column,
  Columns,
  Field,
  Row,
  Select,
  Stack,
  Text,
  TextField,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';

/**
 * Typed fields for an installed check kind, drawn from the configuration schema it declares (the closed JSON-schema
 * subset kinds publish: objects, primitive values and alternatives, enums, kind-tagged variants and lists of records). The draft keeps
 * what the person typed; `contributedConfigValue` turns it into the configuration the kind's schema then validates.
 */
type Schema = Readonly<Record<string, unknown>>;
type Draft = unknown;
type DraftUpdate = (current: Draft) => Draft;
type Translate = ReturnType<typeof usePluginTranslation>;
const K = 'machineServices.healthSetup.contributed';

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
const list = (value: unknown): readonly Draft[] => Array.isArray(value) ? value : [];
const schemaOf = (value: unknown): Schema => record(value);
const properties = (schema: Schema) =>
  Object.entries(record(schema.properties)).map(
    ([key, value]) => [key, schemaOf(value)] as const,
  );
const required = (schema: Schema) =>
  new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((key): key is string => typeof key === 'string')
      : [],
  );
/** A closed set of words: `enum`, or a union of string constants (`anyOf: [{ const: 'above' }, …]`). */
const enumOf = (schema: Schema): string[] | null => {
  if (Array.isArray(schema.enum)) return schema.enum.filter((value): value is string => typeof value === 'string');
  if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0) return null;
  const constants = schema.anyOf.map(schemaOf).map((option) => option.const);
  return constants.every((value): value is string => typeof value === 'string') ? constants : null;
};
const typeOf = (schema: Schema) =>
  typeof schema.type === 'string' ? schema.type : null;

type PrimitiveType = 'string' | 'number' | 'boolean';

function primitiveAlternatives(schema: Schema) {
  if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0) return null;
  const types = schema.anyOf.map((option: unknown) => typeOf(schemaOf(option)));
  return types.every((type): type is PrimitiveType => type === 'string' || type === 'number' || type === 'boolean') ? types : null;
}

function readNumber(draft: unknown) {
  const text = typeof draft === 'string' ? draft.trim() : '';
  return text === '' || !Number.isFinite(Number(text)) ? undefined : Number(text);
}

/** A property name in words ("serviceName" → "Service name"); a declared title wins. */
function labelFor(key: string, schema: Schema): string {
  if (typeof schema.title === 'string' && schema.title.length > 0)
    return schema.title;
  const words = key
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/[_-]+/gu, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Object variants tagged by one constant property (`kind: 'route' | 'runtime' | …`). */
function variants(
  schema: Schema,
): readonly Readonly<{ tag: string; value: string; schema: Schema }>[] | null {
  if (!Array.isArray(schema.anyOf)) return null;
  const options = schema.anyOf.map(schemaOf);
  const first = options[0];
  if (!first) return null;

  for (const [tag, property] of properties(first)) {
    if (typeof property.const !== 'string') continue;
    const values = options.map((option) => schemaOf(record(option.properties)[tag]).const);
    if (values.every((value): value is string => typeof value === 'string') &&
        new Set(values).size === options.length) {
      return values.map((value, index) => ({ tag, value, schema: options[index]! }));
    }
  }
  return null;
}

/** The starting draft: declared defaults, the first choice of an enum or variant, one empty record in a required list. */
export function contributedConfigDraft(schema: Schema, seed?: unknown): Draft {
  if (
    seed !== undefined &&
    schema.const === undefined &&
    typeOf(schema) !== 'object' &&
    !schema.anyOf &&
    typeOf(schema) !== 'array'
  ) {
    return typeof seed === 'number' ? String(seed) : seed;
  }
  if (schema.const !== undefined) return schema.const;
  const primitives = primitiveAlternatives(schema);
  if (primitives) {
    const value = seed ?? schema.default;
    const type = primitives.find(option => option === typeof value);
    return type ? { type, text: String(value) } : { type: primitives[0] };
  }
  const tagged = variants(schema);
  if (tagged) {
    const chosen =
      tagged.find((option) => record(seed)[option.tag] === option.value) ??
      tagged[0]!;
    return contributedConfigDraft(chosen.schema, seed);
  }
  if (typeOf(schema) === 'object') {
    const seeded = record(seed);
    return Object.fromEntries(
      properties(schema).map(([key, property]) => [
        key,
        contributedConfigDraft(property, seeded[key]),
      ]),
    );
  }
  if (typeOf(schema) === 'array') {
    const items = schemaOf(schema.items);
    if (Array.isArray(seed))
      return seed.map((item) => contributedConfigDraft(items, item));
    return typeof schema.minItems === 'number' && schema.minItems > 0
      ? [contributedConfigDraft(items)]
      : [];
  }
  if (schema.default !== undefined)
    return typeof schema.default === 'number'
      ? String(schema.default)
      : schema.default;
  return enumOf(schema)?.[0] ?? '';
}

/** The configuration the draft says: trimmed text, parsed numbers, and empty optional fields left out. */
export function contributedConfigValue(schema: Schema, draft: Draft): unknown {
  if (schema.const !== undefined) return schema.const;
  if (primitiveAlternatives(schema)) {
    const { type, text } = record(draft);
    if (typeof text !== 'string') return undefined;
    if (type === 'number') return readNumber(text);
    if (type === 'boolean') return text === 'true';
    return text;
  }
  const tagged = variants(schema);
  if (tagged) {
    const chosen =
      tagged.find((option) => record(draft)[option.tag] === option.value) ??
      tagged[0]!;
    return contributedConfigValue(chosen.schema, draft);
  }
  const type = typeOf(schema);
  if (type === 'object') {
    const values = record(draft);
    return Object.fromEntries(
      properties(schema).flatMap(([key, property]) => {
        const value = contributedConfigValue(property, values[key]);
        // An explicitly typed empty string in a primitive union is a value.
        return value === undefined || (value === '' && !primitiveAlternatives(property)) ? [] : [[key, value]];
      }),
    );
  }
  if (type === 'array')
    return (Array.isArray(draft) ? draft : []).map((item) =>
      contributedConfigValue(schemaOf(schema.items), item),
    );
  if (type === 'number' || type === 'integer') return readNumber(draft);
  return typeof draft === 'string' ? draft.trim() : draft;
}

export type ContributedBoundField = Readonly<{
  label: string;
  displayValue: string;
}>;

type FieldProps = Readonly<{
  schema: Schema;
  label: string;
  draft: Draft;
  optional: boolean;
  testID: string;
  bound?: ContributedBoundField;
  onChange: (update: DraftUpdate) => void;
  t: Translate;
}>;

/** One property: a field, a select, a tagged variant, a nested group or a list of records. */
function SchemaField(props: FieldProps): ReactElement | null {
  const { schema, label, draft, t } = props;
  if (schema.const !== undefined) return null;
  if (props.bound) {
    return h(
      Field,
      {
        label: props.bound.label,
        required: !props.optional,
        testID: props.testID,
        ...(typeof schema.description === 'string'
          ? { description: schema.description }
          : {}),
      },
      h(Text, { value: props.bound.displayValue }),
    );
  }
  const tagged = variants(schema);
  if (tagged) {
    const chosen =
      tagged.find((option) => record(draft)[option.tag] === option.value) ??
      tagged[0]!;
    return h(
      Stack,
      { gap: 'medium' },
      h(
        Field,
        { label },
        h(Select, {
          label,
          presentation: 'field',
          value: chosen.value,
          testID: props.testID,
          options: tagged.map((option) => ({
            value: option.value,
            label: labelFor(option.value, {}),
          })),
          onChange: (next) => {
            const option = tagged.find((item) => item.value === next);
            if (option) props.onChange(() => contributedConfigDraft(option.schema));
          },
        }),
      ),
      h(ObjectFields, {
        schema: chosen.schema,
        draft,
        onChange: props.onChange,
        testID: props.testID,
        t,
      }),
    );
  }
  const type = typeOf(schema);
  if (type === 'object') {
    return h(
      Field,
      { label },
      h(ObjectFields, {
        schema,
        draft,
        onChange: props.onChange,
        testID: props.testID,
        t,
        inline: true,
      }),
    );
  }
  if (type === 'array' && typeOf(schemaOf(schema.items)) === 'object') {
    const items = list(draft);
    const itemSchema = schemaOf(schema.items);
    const minimum = typeof schema.minItems === 'number' ? schema.minItems : 0;
    return h(
      Field,
      { label },
      h(
        Stack,
        { gap: 'small' },
        ...items.map((item, index) =>
          h(
            Row,
            { key: index, gap: 'small', align: 'flex-end' },
            h(
              Stack,
              { grow: true },
              h(ObjectFields, {
                schema: itemSchema,
                draft: item,
                testID: `${props.testID}-${index}`,
                t,
                inline: true,
                onChange: (update) =>
                  props.onChange((current) =>
                    list(current).map((item, position) =>
                      position === index ? update(item) : item,
                    ),
                  ),
              }),
            ),
            items.length > minimum
              ? h(Button, {
                  title: t(`${K}.remove`, 'Remove'),
                  variant: 'secondary',
                  onPress: () =>
                    props.onChange((current) =>
                      list(current).filter((_, position) => position !== index),
                    ),
                })
              : null,
          ),
        ),
        h(
          Row,
          {},
          h(Button, {
            title: t(`${K}.addItem`, 'Add another'),
            variant: 'secondary',
            testID: `${props.testID}-add`,
            onPress: () =>
              props.onChange((current) => [...list(current), contributedConfigDraft(itemSchema)]),
          }),
        ),
      ),
    );
  }
  const primitives = primitiveAlternatives(schema);
  if (primitives) {
    const entry = record(draft);
    const type = primitives.find(option => option === entry.type) ?? primitives[0];
    const value = typeof entry.text === 'string' ? entry.text : undefined;
    const setValue = (text: string) => props.onChange(() => ({ type, text }));
    const typeLabel = t(`${K}.valueType`, '{label} type', { label });
    const typeNames = {
      string: t(`${K}.type.text`, 'Text'),
      number: t(`${K}.type.number`, 'Number'),
      boolean: t(`${K}.type.boolean`, 'Boolean'),
    };
    return h(Stack, { gap: 'small' },
      h(Field, { label: typeLabel }, h(Select, {
        label: typeLabel, presentation: 'field', value: type, testID: `${props.testID}-type`,
        options: primitives.map(option => ({ value: option, label: typeNames[option] })),
        onChange: next => {
          const selected = primitives.find(option => option === next);
          if (selected && selected !== type) props.onChange(() => ({ type: selected }));
        },
      })),
      h(Field, { label, required: !props.optional },
        type === 'boolean' ? h(Select, {
          label, presentation: 'field', value: value ?? null, testID: props.testID,
          options: [
            { value: 'true', label: t(`${K}.boolean.true`, 'True') },
            { value: 'false', label: t(`${K}.boolean.false`, 'False') },
          ],
          onChange: next => { if (typeof next === 'string') setValue(next); },
        }) : h(TextField, {
          label, presentation: 'field', value: value ?? '', testID: props.testID, onChange: setValue,
          ...(type === 'number' ? { keyboardType: 'numeric' as const } : { autoCorrect: false, autoCapitalize: 'none' as const }),
        })),
    );
  }
  const choices = enumOf(schema);
  if (choices) {
    return h(
      Field,
      { label },
      h(Select, {
        label,
        presentation: 'field',
        value: typeof draft === 'string' ? draft : choices[0],
        testID: props.testID,
        options: choices.map((value) => ({
          value,
          label: labelFor(value, {}),
        })),
        onChange: (next) => {
          if (typeof next === 'string') props.onChange(() => next);
        },
      }),
    );
  }
  const numeric = type === 'number' || type === 'integer';
  return h(
    Field,
    {
      label,
      required: !props.optional,
      ...(typeof schema.description === 'string'
        ? { description: schema.description }
        : {}),
    },
    h(TextField, {
      label,
      value: typeof draft === 'string' ? draft : '',
      presentation: 'field',
      testID: props.testID,
      onChange: (next: string) => props.onChange(() => next),
      ...(numeric
        ? { keyboardType: 'numeric' as const }
        : { autoCapitalize: 'none' as const, autoCorrect: false }),
    }),
  );
}

/** An object's properties; a small group (a threshold, a route) sits in columns that recompose to one on phones. */
function ObjectFields(
  props: Readonly<{
    schema: Schema;
    draft: Draft;
    boundFields?: Readonly<Record<string, ContributedBoundField>>;
    onChange: (update: DraftUpdate) => void;
    testID: string;
    t: Translate;
    inline?: boolean;
  }>,
): ReactElement {
  const values = record(props.draft);
  const needed = required(props.schema);
  const fields = properties(props.schema).flatMap(([key, property]) =>
    property.const !== undefined
      ? []
      : [
          h(SchemaField, {
            key,
            schema: property,
            label: labelFor(key, property),
            draft: values[key],
            optional: !needed.has(key),
            testID: `${props.testID}-${key}`,
            bound: props.boundFields?.[key],
            t: props.t,
            // The menu can close before its selection commits. Apply the edit to the draft at commit time.
            onChange: (update) => props.onChange((current) => {
              const fields = record(current);
              return { ...fields, [key]: update(fields[key]) };
            }),
          }),
        ],
  );
  const simple =
    props.inline &&
    fields.length > 1 &&
    fields.length <= 3 &&
    properties(props.schema).every(
      ([, property]) =>
        typeOf(property) !== 'object' &&
        typeOf(property) !== 'array' &&
        !property.anyOf,
    );
  return simple
    ? h(
        Columns,
        { columns: fields.length as 2 | 3, minColumnWidth: 140 },
        ...fields.map((field, index) => h(Column, { key: index }, field)),
      )
    : h(Stack, { gap: 'medium' }, ...fields);
}

/** The installed kind's configuration as typed fields. */
export function ContributedConfigFields(
  props: Readonly<{
    schema: Schema;
    draft: Draft;
    boundFields?: Readonly<Record<string, ContributedBoundField>>;
    onChange: (update: DraftUpdate) => void;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  return h(ObjectFields, {
    schema: props.schema,
    draft: props.draft,
    boundFields: props.boundFields,
    onChange: props.onChange,
    testID: 'health-setup-contributed',
    t,
  });
}
