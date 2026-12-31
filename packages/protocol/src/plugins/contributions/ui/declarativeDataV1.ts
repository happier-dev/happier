import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';
import { asProtocolZod } from '../../actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../../contributionIdentity.js';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '../../actions/jsonSchemaValidation.js';
import { PluginJsonSchemaV2Schema, PluginJsonValueV2Schema, PluginLocalizedStringV2Schema, type PluginJsonSchemaV2, type PluginJsonValueV2 } from '../publicTypes.js';

export const PluginDeclarativeDataFieldV1Schema = lazyZodSchema(() => z.strictObject({
  path: z.array(z.string().check(z.minLength(1))), type: z.enum(['string', 'number', 'boolean']),
}));
export type PluginDeclarativeDataFieldV1 = z.infer<typeof PluginDeclarativeDataFieldV1Schema>;

/** Resource inputs are the exact mounted consumer inputs, never RPC overrides. */
export const PluginDeclarativeDataSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('resource'), resource: asProtocolZod(PluginContributionIdentityV1Schema),
    inputSchema: PluginJsonSchemaV2Schema, input: z.optional(PluginJsonValueV2Schema), outputSchema: PluginJsonSchemaV2Schema }),
  z.strictObject({ kind: z.literal('value'), value: PluginJsonValueV2Schema }),
]));
export type PluginDeclarativeDataSourceV1 = z.infer<typeof PluginDeclarativeDataSourceV1Schema>;

const column = z.strictObject({ label: PluginLocalizedStringV2Schema, field: PluginDeclarativeDataFieldV1Schema,
  priority: z.optional(z.enum(['primary', 'secondary'])), proportion: z.optional(z.boolean()) });
const meaning = z.enum(['good', 'bad', 'neutral']);
const markState = z.strictObject({ label: PluginLocalizedStringV2Schema, meaning });
const mark = z.strictObject({ field: PluginDeclarativeDataFieldV1Schema, whenTrue: markState, whenFalse: markState });
export const PluginDeclarativeMetricNodeV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('metric'), label: PluginLocalizedStringV2Schema,
  data: PluginDeclarativeDataSourceV1Schema, value: PluginDeclarativeDataFieldV1Schema, unit: z.optional(PluginLocalizedStringV2Schema),
  comparison: z.optional(z.strictObject({ value: PluginDeclarativeDataFieldV1Schema, label: PluginLocalizedStringV2Schema, meaning })) }));
export const PluginDeclarativeTableNodeV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('table'), label: z.optional(PluginLocalizedStringV2Schema),
  data: PluginDeclarativeDataSourceV1Schema, rows: z.array(z.string().check(z.minLength(1))), columns: z.array(column).check(z.minLength(1)),
  incomplete: z.optional(z.boolean()), mark: z.optional(mark),
  // Only a live document host can use this input, against its own admitted document Resource.
  next: z.optional(PluginJsonValueV2Schema),
}));
export const PluginDeclarativeRowsNodeV1Schema = lazyZodSchema(() => z.extend(z.omit(PluginDeclarativeTableNodeV1Schema, { next: true }), { kind: z.literal('rows') }));
/** `period` marks a time axis (days, weeks, months): set only by a producer that maps one, never for categories. */
const chartAxis = lazyZodSchema(() => z.strictObject({ ...PluginDeclarativeDataFieldV1Schema.shape, period: z.optional(z.literal(true)) }));
const chart = z.strictObject({ kind: z.literal('chart'), label: PluginLocalizedStringV2Schema,
  data: PluginDeclarativeDataSourceV1Schema, rows: z.array(z.string().check(z.minLength(1))), x: chartAxis });
const partial = z.strictObject({ field: PluginDeclarativeDataFieldV1Schema, label: PluginLocalizedStringV2Schema });
/** Legacy x/y is N=1; neutral long rows declare exactly one series/value mapping. */
export const PluginDeclarativeChartNodeV1Schema = lazyZodSchema(() => z.union([
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(chart, { style: z.enum(['bar', 'line']), y: PluginDeclarativeDataFieldV1Schema,
    partial: z.optional(partial) })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(chart, { style: z.enum(['bar', 'line', 'area']), series: PluginDeclarativeDataFieldV1Schema,
    value: PluginDeclarativeDataFieldV1Schema })),
]));
export const PLUGIN_DECLARATIVE_COUNTED_GROUP_STATES_V1 = ['known', 'needsYou', 'asks'] as const;
export type PluginDeclarativeCountedGroupStateV1 = typeof PLUGIN_DECLARATIVE_COUNTED_GROUP_STATES_V1[number];

export const PluginDeclarativeCountedGroupsNodeV1Schema = lazyZodSchema(() => {
  const path = PluginDeclarativeDataFieldV1Schema.shape.path;
  const textField = z.strictObject({ path, type: z.literal('string') });
  return z.strictObject({
    kind: z.literal('countedGroups'), label: PluginLocalizedStringV2Schema,
    data: PluginDeclarativeDataSourceV1Schema, rows: path,
    name: textField, count: z.strictObject({ path, type: z.literal('number') }),
    example: z.optional(textField), state: textField,
    sourceName: z.optional(z.string().check(z.trim(), z.minLength(1))),
    sourceService: z.optional(asProtocolZod(PluginContributionIdentityV1Schema)),
    total: z.optional(z.number().check(z.int(), z.nonnegative())),
    reading: z.optional(z.literal(true)),
    requestId: z.optional(textField),
  });
});
export type PluginDeclarativeCountedGroupsNodeV1 = z.infer<typeof PluginDeclarativeCountedGroupsNodeV1Schema>;

const dataNodeSchemas = {
  metric: PluginDeclarativeMetricNodeV1Schema,
  table: PluginDeclarativeTableNodeV1Schema,
  rows: PluginDeclarativeRowsNodeV1Schema,
  chart: PluginDeclarativeChartNodeV1Schema,
  countedGroups: PluginDeclarativeCountedGroupsNodeV1Schema,
};
export type PluginDeclarativeDataNodeV1 = z.infer<typeof dataNodeSchemas[keyof typeof dataNodeSchemas]>;
export const PLUGIN_DECLARATIVE_DATA_NODE_V1_KINDS = Object.freeze(
  Object.keys(dataNodeSchemas) as PluginDeclarativeDataNodeV1['kind'][],
);

const countedGroupFields = ['name', 'count', 'example', 'state', 'requestId'] as const;

/** Messages describe the declared contract and group position without including submitted values. */
export class PluginDeclarativeCountedGroupsError extends Error {}

export function isPluginDeclarativeDataNodeV1(node: { kind: string }): node is PluginDeclarativeDataNodeV1 {
  return Object.hasOwn(dataNodeSchemas, node.kind);
}

export function readPluginDeclarativeDataFieldsV1(node: PluginDeclarativeDataNodeV1): readonly PluginDeclarativeDataFieldV1[] {
  if (node.kind === 'metric') return [node.value, ...(node.comparison ? [node.comparison.value] : [])];
  if (node.kind === 'chart') {
    return [node.x, ...('y' in node ? [node.y, ...(node.partial ? [node.partial.field] : [])] : [node.series, node.value])];
  }
  if (node.kind === 'countedGroups') return countedGroupFields.flatMap(key => node[key] ?? []);
  return [...node.columns.map((entry) => entry.field), ...(node.mark ? [node.mark.field] : [])];
}

export function excludePluginDeclarativeDataFieldsV1(
  node: PluginDeclarativeDataNodeV1,
  isExcluded: (field: PluginDeclarativeDataFieldV1) => boolean,
): PluginDeclarativeDataNodeV1 | null {
  if (node.kind === 'metric') {
    if (isExcluded(node.value)) return null;
    const { comparison, ...metric } = node;
    return comparison && isExcluded(comparison.value) ? metric : node;
  }
  if (node.kind === 'chart') {
    if (isExcluded(node.x)) return null;
    if ('y' in node) {
      if (isExcluded(node.y)) return null;
      const { partial, ...chart } = node;
      return partial && isExcluded(partial.field) ? chart : node;
    }
    return isExcluded(node.series) || isExcluded(node.value) ? null : node;
  }
  if (node.kind === 'countedGroups') {
    if (isExcluded(node.name) || isExcluded(node.count) || isExcluded(node.state)) return null;
    const { example, requestId, ...groups } = node;
    return { ...groups, ...(example && !isExcluded(example) ? { example } : {}),
      ...(requestId && !isExcluded(requestId) ? { requestId } : {}) };
  }
  const { mark, ...table } = node;
  const columns = node.columns.filter((column) => !isExcluded(column.field));
  const excludeMark = mark && isExcluded(mark.field);
  return columns.length ? { ...table, columns, ...(mark && !excludeMark ? { mark } : {}) } : null;
}

function schemaAt(root: PluginJsonSchemaV2, path: readonly string[]): PluginJsonSchemaV2 | undefined {
  let schema: PluginJsonSchemaV2 | undefined = root;
  for (const key of path) schema = schema?.type === 'object' ? schema.properties?.[key] : undefined;
  return schema;
}

function readPluginDeclarativeDataPathV1(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, key)) return undefined;
    current = (current as Readonly<Record<string, unknown>>)[key];
  }
  return current;
}

/** A value chart may name a category separately from the value that identifies it. */
export function readPluginDeclarativeChartCategoryLabelV1(node: z.infer<typeof PluginDeclarativeChartNodeV1Schema>, row: unknown) {
  if (node.x.period || node.data.kind !== 'value') return undefined;
  const label = readPluginDeclarativeDataPathV1(row, ['categoryLabel']);
  if (label === undefined) return undefined;
  const parsed = PluginLocalizedStringV2Schema.safeParse(label);
  return parsed.success ? parsed.data : undefined;
}

export function readPluginDeclarativeDataFieldV1(value: unknown, field: PluginDeclarativeDataFieldV1): string | number | boolean {
  const current = readPluginDeclarativeDataPathV1(value, field.path);
  if (typeof current !== field.type || (typeof current === 'number' && !Number.isFinite(current))) throw new Error('declarative_data_field_invalid');
  return current as string | number | boolean;
}

export function readPluginDeclarativeDataRowsV1(value: unknown, path: readonly string[]): readonly unknown[] {
  let current = value;
  for (const key of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current) || !Object.prototype.hasOwnProperty.call(current, key)) throw new Error('declarative_data_rows_invalid');
    current = (current as Readonly<Record<string, unknown>>)[key];
  }
  if (!Array.isArray(current)) throw new Error('declarative_data_rows_invalid');
  return current;
}

/** Shared field semantics also apply before a symbolic public source has values. */
export function validatePluginDeclarativeDataNodeFieldTypesV1(node: PluginDeclarativeDataNodeV1): void {
  if ((node.kind === 'rows' || node.kind === 'table') && node.mark && node.mark.field.type !== 'boolean') throw new Error('declarative_data_field_invalid');
  if (node.kind === 'chart' && (node.x.type === 'boolean' || ('y' in node ? node.y.type !== 'number'
    : node.series.type !== 'string' || node.value.type !== 'number'))) throw new Error('declarative_data_field_invalid');
  if (node.kind === 'chart' && 'y' in node && node.partial && node.partial.field.type !== 'boolean') throw new Error('declarative_data_field_invalid');
  if ((node.kind === 'rows' || node.kind === 'table') && node.columns.some((entry) => entry.proportion && entry.field.type !== 'number')) throw new Error('declarative_data_field_invalid');
}

/** Validate at document admission and again at the Resource output boundary. */
export function validatePluginDeclarativeDataNodeV1(node: PluginDeclarativeDataNodeV1, output?: unknown): void {
  validatePluginDeclarativeDataNodeFieldTypesV1(node);
  const fields = readPluginDeclarativeDataFieldsV1(node);
  if (node.data.kind === 'resource') {
    const inputValidator = compilePluginJsonSchema(node.data.inputSchema);
    if (node.data.input !== undefined && !isValidPluginJsonSchemaValue(inputValidator, node.data.input)) throw new Error('declarative_data_input_invalid');
    const root = node.kind === 'metric' ? node.data.outputSchema : schemaAt(node.data.outputSchema, node.rows)?.items;
    if (!root || Array.isArray(root) || (node.kind !== 'metric' && schemaAt(node.data.outputSchema, node.rows)?.type !== 'array')) {
      if (node.kind === 'countedGroups') throw new PluginDeclarativeCountedGroupsError('The countedGroups rows path must point to an array with a declared item schema.');
      throw new Error('declarative_data_rows_invalid');
    }
    for (const field of fields) {
      const declared = schemaAt(root, field.path);
      if (!declared || (declared.type !== field.type && !(field.type === 'number' && declared.type === 'integer'))) {
        if (node.kind === 'countedGroups') {
          const key = countedGroupFields.find(key => node[key] === field);
          throw new PluginDeclarativeCountedGroupsError(`The Resource output schema must declare the countedGroups ${key} field as ${field.type}.`);
        }
        throw new Error('declarative_data_field_invalid');
      }
    }
    const validateOutput = compilePluginJsonSchema(node.data.outputSchema);
    if (output === undefined) return;
    if (!isValidPluginJsonSchemaValue(validateOutput, output)) throw new Error('declarative_data_output_invalid');
  }
  const value = node.data.kind === 'value' ? node.data.value : output;
  if (node.kind === 'countedGroups') {
    validateCountedGroupRows(node, value);
    return;
  }
  const rows = node.kind === 'metric' ? [value] : readPluginDeclarativeDataRowsV1(value, node.rows);
  for (const row of rows) for (const field of fields) readPluginDeclarativeDataFieldV1(row, field);
  if (node.kind === 'chart' && 'series' in node) {
    const coordinates = new Set<string>();
    for (const row of rows) {
      const key = JSON.stringify([readPluginDeclarativeDataFieldV1(row, node.x), readPluginDeclarativeDataFieldV1(row, node.series)]);
      // Mapping never aggregates or silently overwrites a displayed observation.
      if (coordinates.has(key)) throw new Error('declarative_data_chart_duplicate');
      coordinates.add(key);
    }
  }
}

/** An unmapped row has no question link. */
export function readPluginDeclarativeCountedGroupRequestIdV1(node: PluginDeclarativeCountedGroupsNodeV1, row: unknown): string | undefined {
  if (!node.requestId) return undefined;
  const id = readPluginDeclarativeDataPathV1(row, node.requestId.path);
  if (id === undefined) return undefined;
  if (typeof id !== 'string' || id.length === 0 || id.trim() !== id) {
    throw new PluginDeclarativeCountedGroupsError('A countedGroups requestId must be a non-empty question request ID.');
  }
  return id;
}

function validateCountedGroupRows(node: PluginDeclarativeCountedGroupsNodeV1, value: unknown): void {
  let rows: readonly unknown[];
  try { rows = readPluginDeclarativeDataRowsV1(value, node.rows); }
  catch { throw new PluginDeclarativeCountedGroupsError('The countedGroups rows path must point to an array of groups.'); }
  let subtotal = 0;
  for (const [index, row] of rows.entries()) {
    for (const key of countedGroupFields) {
      const field = node[key];
      if (!field) continue;
      if (key === 'requestId') {
        readPluginDeclarativeCountedGroupRequestIdV1(node, row);
        continue;
      }
      let scalar: string | number | boolean | undefined;
      try { scalar = readPluginDeclarativeDataFieldV1(row, field); }
      catch { /* Missing and mistyped values use the same repair message. */ }
      const prefix = `Group ${index + 1} ${key} must be`;
      if (key === 'count') {
        if (typeof scalar !== 'number' || !Number.isInteger(scalar) || scalar < 0) {
          throw new PluginDeclarativeCountedGroupsError(`${prefix} a whole number, 0 or more.`);
        }
        if (node.total !== undefined) subtotal += scalar;
      } else if (key === 'state') {
        if (!PLUGIN_DECLARATIVE_COUNTED_GROUP_STATES_V1.some(state => state === scalar)) {
          throw new PluginDeclarativeCountedGroupsError(`${prefix} one of ${PLUGIN_DECLARATIVE_COUNTED_GROUP_STATES_V1.join(', ')}.`);
        }
      } else if (typeof scalar !== 'string') {
        throw new PluginDeclarativeCountedGroupsError(`${prefix} a string.`);
      }
    }
  }
  if (node.total !== undefined && node.total < subtotal) {
    throw new PluginDeclarativeCountedGroupsError('The countedGroups total must cover all displayed groups.');
  }
}

/** Only displayed scalar fields are copied; undeclared/private output never is. */
export function freezePluginDeclarativeDataNodeV1(node: PluginDeclarativeDataNodeV1, output: unknown): PluginDeclarativeDataNodeV1 {
  validatePluginDeclarativeDataNodeV1(node, output);
  const value = node.data.kind === 'value' ? node.data.value : output;
  if (node.kind === 'metric') {
    if (!node.comparison) return { ...node, data: { kind: 'value', value: readPluginDeclarativeDataFieldV1(value, node.value) }, value: { path: [], type: node.value.type } };
    return { ...node, data: { kind: 'value', value: { value: readPluginDeclarativeDataFieldV1(value, node.value),
      comparison: readPluginDeclarativeDataFieldV1(value, node.comparison.value) } }, value: { path: ['value'], type: node.value.type },
      comparison: { ...node.comparison, value: { path: ['comparison'], type: node.comparison.value.type } } };
  }
  const rows = readPluginDeclarativeDataRowsV1(value, node.rows);
  if (node.kind === 'countedGroups') {
    const { example, requestId: _requestId, ...groups } = node;
    return {
      ...groups, rows: [],
      data: { kind: 'value', value: rows.map(row => ({
        name: readPluginDeclarativeDataFieldV1(row, node.name),
        count: readPluginDeclarativeDataFieldV1(row, node.count),
        ...(example ? { example: readPluginDeclarativeDataFieldV1(row, example) } : {}),
        state: readPluginDeclarativeDataFieldV1(row, node.state),
      })) },
      name: { path: ['name'], type: 'string' }, count: { path: ['count'], type: 'number' },
      ...(example ? { example: { path: ['example'], type: 'string' } } : {}), state: { path: ['state'], type: 'string' },
    };
  }
  if (node.kind === 'chart') {
    const category = (row: unknown): Record<string, PluginJsonValueV2> => {
      const fields: Record<string, PluginJsonValueV2> = { x: readPluginDeclarativeDataFieldV1(row, node.x) };
      const label = readPluginDeclarativeChartCategoryLabelV1(node, row);
      if (label !== undefined) fields.categoryLabel = typeof label === 'string' ? label : {
        key: label.key, fallback: label.fallback, ...(label.params === undefined ? {} : { params: label.params }),
      };
      return fields;
    };
    if ('y' in node) return {
      ...node, data: { kind: 'value', value: rows.map(row => ({
        ...category(row), y: readPluginDeclarativeDataFieldV1(row, node.y),
        ...(node.partial ? { partial: readPluginDeclarativeDataFieldV1(row, node.partial.field) } : {}),
      })) }, rows: [], x: { ...node.x, path: ['x'] }, y: { path: ['y'], type: 'number' },
      ...(node.partial ? { partial: { ...node.partial, field: { path: ['partial'], type: 'boolean' } } } : {}),
    };
    return { ...node, data: { kind: 'value', value: rows.map(row => ({ ...category(row),
      series: readPluginDeclarativeDataFieldV1(row, node.series), value: readPluginDeclarativeDataFieldV1(row, node.value) })) },
      rows: [], x: { ...node.x, path: ['x'] }, series: { path: ['series'], type: 'string' }, value: { path: ['value'], type: 'number' } };
  }
  const visible = node.kind === 'table' ? (({ next: _next, ...table }) => table)(node) : node;
  return { ...visible, data: { kind: 'value', value: rows.map((row) => ({
    ...Object.fromEntries(node.columns.map((entry, index) => [`c${index}`, readPluginDeclarativeDataFieldV1(row, entry.field)])),
    ...(node.mark ? { mark: readPluginDeclarativeDataFieldV1(row, node.mark.field) } : {}),
  })) }, rows: [], columns: node.columns.map((entry, index) => ({ ...entry, field: { path: [`c${index}`], type: entry.field.type } })),
  ...(node.mark ? { mark: { ...node.mark, field: { path: ['mark'], type: 'boolean' } } } : {}) };
}

/**
 * Whether a data node shows text taken from its rows, which can include people's names: a string
 * metric, any string column, a chart series, or a string x axis not marked as a period.
 */
export function pluginDeclarativeDataNodeShowsTextV1(node: PluginDeclarativeDataNodeV1): boolean {
  if (node.kind === 'countedGroups') return true;
  if (node.kind === 'metric') return node.value.type === 'string' || node.comparison?.value.type === 'string';
  if (node.kind === 'chart') return 'series' in node || (node.x.type === 'string' && node.x.period !== true);
  return node.columns.some((column) => column.field.type === 'string');
}

/**
 * Whether a declarative document (authored or host-normalized) shows text from its data. A data
 * node that cannot be read counts as text: a digest starts with it left out. Only data nodes count:
 * a plain `text` node is treated as fixed copy, so a producer that builds one from row data would read
 * as sending none (today's only `text` producer, Analytics View, uses its title and labels).
 */
export function pluginDeclarativeDocumentShowsTextV1(root: unknown): boolean {
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    // Normalized render trees carry host-only path/order annotations.
    const { path: _path, order: _order, ...record } = value as Readonly<Record<string, unknown>>;
    const tag = typeof record.kind === 'string' ? { kind: record.kind } : null;
    if (tag && isPluginDeclarativeDataNodeV1(tag)) {
      const parsed = dataNodeSchemas[tag.kind].safeParse(record);
      if (!parsed.success || pluginDeclarativeDataNodeShowsTextV1(parsed.data)) return true;
      continue;
    }
    if (Array.isArray(record.children)) pending.push(...record.children);
  }
  return false;
}
