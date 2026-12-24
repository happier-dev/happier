/**
 * Bulk rows for a parameterised Work: a CSV (RFC 4180, header row) or a JSON array of objects, its columns matched to
 * the Work's parameters, and each record turned into one `template/apply` row. Values keep their declared kind here only
 * as far as the text of a cell allows (a number, a switch, an option, a theme); `applyDesignParameters` stays the one
 * owner that accepts or refuses them.
 */
import type { applyDesignParameters } from '../../artifacts/designParameters.js';
import type {
  DesignParameterV1,
  DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import { say } from '../designText.js';

/** A parameter value as `template/apply` takes it (the owner's JSON input). */
export type DesignParameterValue = Parameters<typeof applyDesignParameters>[2]['rows'][number]['values'][string];
export type DesignBulkRecord = Readonly<Record<string, DesignParameterValue>>;
export type DesignBulkSource = Readonly<{
  name: string;
  columns: readonly string[];
  records: readonly DesignBulkRecord[];
}>;
/** Column → parameter key; `null` is a column the rows do not use. */
export type DesignBulkMapping = Readonly<Record<string, string | null>>;
export type DesignBulkRow = {
  title?: string;
  values: Record<string, DesignParameterValue>;
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let fieldStart = 0;
  let quoted = false;
  let usedQuotes = false;
  const finishField = (end: number) => {
    row.push(usedQuotes ? field : text.slice(fieldStart, end));
    field = '';
    usedQuotes = false;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else quoted = false;
    } else if (char === '"' && !usedQuotes && index === fieldStart) {
      quoted = true;
      usedQuotes = true;
    } else if (char === ',') {
      finishField(index);
      fieldStart = index + 1;
    } else if (char === '\n' || char === '\r') {
      // An empty quoted field is a record. Only skip lines without a field.
      if (row.length || usedQuotes || index !== fieldStart) {
        finishField(index);
        rows.push(row);
        row = [];
      }
      if (char === '\r' && text[index + 1] === '\n') index++;
      fieldStart = index + 1;
    } else if (usedQuotes) {
      field += char;
    }
  }
  if (quoted) throw new Error(say('plugins.design.ui.aQuotedValueIsNever', 'A quoted value is never closed.'));
  if (usedQuotes || fieldStart < text.length || row.length) {
    finishField(text.length);
    rows.push(row);
  }
  return rows;
}

function isRecord(value: unknown): value is Record<string, DesignParameterValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Rows from a pasted or chosen file; a message a person can act on when the text is neither shape. */
export function parseDesignBulkRows(
  text: string,
  name: string,
): DesignBulkSource {
  const trimmed = text.trim();
  if (!trimmed) throw new Error(say('plugins.design.ui.thereAreNoRowsTo', 'There are no rows to use.'));
  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(say('plugins.design.ui.theJsonCouldNotBe', 'The JSON could not be read.'));
    }
    if (!Array.isArray(parsed) || !parsed.every(isRecord))
      throw new Error(say('plugins.design.ui.useAJsonListOf', 'Use a JSON list of objects, one per row.'));
    if (!parsed.length) throw new Error(say('plugins.design.ui.thereAreNoRowsTo', 'There are no rows to use.'));
    const columns = [
      ...new Set(parsed.flatMap((record) => Object.keys(record))),
    ];
    return { name, columns, records: parsed };
  }
  const [header, ...body] = parseCsv(trimmed);
  const columns = header!.map((column) => column.trim());
  if (columns.some((column) => !column))
    throw new Error(say('plugins.design.ui.everyColumnNeedsAName', 'Every column needs a name in the first row.'));
  if (new Set(columns).size !== columns.length)
    throw new Error(say('plugins.design.ui.twoColumnsShareAName', 'Two columns share a name in the first row.'));
  if (!body.length)
    throw new Error(say('plugins.design.ui.thereAreNoRowsUnder', 'There are no rows under the column names.'));
  const records = body.map((cells, index) => {
    if (cells.length > columns.length)
      throw new Error(
        say('plugins.design.ui.rowHasMoreValuesThan', 'Row {value} has more values than there are columns.', { value: index + 1 }),
      );
    return Object.fromEntries(
      cells.map((cell, column) => [columns[column]!, cell]),
    );
  });
  return { name, columns, records };
}

const fold = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/gu, '');

type EnumLookup = Readonly<{
  exact: ReadonlySet<string>;
  folded: ReadonlyMap<string, string>;
}>;
type ParameterLookup = Readonly<{
  byKey: ReadonlyMap<string, DesignParameterV1>;
  enums: ReadonlyMap<string, EnumLookup>;
}>;
type ModeLookup = Readonly<{
  exact: ReadonlySet<string>;
  folded: ReadonlyMap<string, string>;
}>;

const EMPTY_PARAMETER_LOOKUP: ParameterLookup = {
  byKey: new Map(),
  enums: new Map(),
};
const parameterLookupCache = new WeakMap<
  readonly DesignParameterV1[],
  ParameterLookup
>();
const modeLookupCache = new WeakMap<
  DesignWorkV1['themeModes'],
  ModeLookup
>();

function parameterLookupOf(
  parameters: readonly DesignParameterV1[] | undefined,
): ParameterLookup {
  if (!parameters || parameters.length === 0) return EMPTY_PARAMETER_LOOKUP;
  const cached = parameterLookupCache.get(parameters);
  if (cached) return cached;
  const byKey = new Map<string, DesignParameterV1>();
  const enums = new Map<string, EnumLookup>();
  for (const parameter of parameters) {
    byKey.set(parameter.key, parameter);
    if (parameter.kind === 'enum') {
      const exact = new Set<string>();
      const folded = new Map<string, string>();
      for (const option of parameter.options) {
        exact.add(option);
        const key = fold(option);
        if (!folded.has(key)) folded.set(key, option);
      }
      enums.set(parameter.key, { exact, folded });
    }
  }
  const built: ParameterLookup = { byKey, enums };
  parameterLookupCache.set(parameters, built);
  return built;
}

function modeLookupOf(modes: DesignWorkV1['themeModes']): ModeLookup {
  const cached = modeLookupCache.get(modes);
  if (cached) return cached;
  const exact = new Set<string>();
  const folded = new Map<string, string>();
  for (const mode of modes) {
    exact.add(mode.id);
    const nameKey = fold(mode.name);
    if (!folded.has(nameKey)) folded.set(nameKey, mode.id);
    if (!folded.has(mode.kind)) folded.set(mode.kind, mode.id);
  }
  const built: ModeLookup = { exact, folded };
  modeLookupCache.set(modes, built);
  return built;
}

/** Each column to the parameter with its key (or, failing that, its label); the rest are not used. */
export function designBulkMapping(
  columns: readonly string[],
  parameters: readonly DesignParameterV1[],
): DesignBulkMapping {
  const byExactKey = new Map<string, string>();
  const byFoldedKey = new Map<string, string>();
  const byFoldedLabel = new Map<string, string>();
  for (const parameter of parameters) {
    if (!byExactKey.has(parameter.key)) byExactKey.set(parameter.key, parameter.key);
    const foldedKey = fold(parameter.key);
    if (!byFoldedKey.has(foldedKey)) byFoldedKey.set(foldedKey, parameter.key);
    const foldedLabel = fold(parameter.label);
    if (!byFoldedLabel.has(foldedLabel)) byFoldedLabel.set(foldedLabel, parameter.key);
  }
  const taken = new Set<string>();
  const mapping: Record<string, string | null> = {};
  for (const column of columns) {
    let match = byExactKey.get(column);
    if (!match) {
      const foldedColumn = fold(column);
      match = byFoldedKey.get(foldedColumn) ?? byFoldedLabel.get(foldedColumn);
    }
    if (!match || taken.has(match)) {
      mapping[column] = null;
    } else {
      taken.add(match);
      mapping[column] = match;
    }
  }
  return mapping;
}

/** A cell's text as its parameter's value where the text says it plainly; anything else goes to the owner as written. */
function cellValue(
  parameter: DesignParameterV1,
  cell: DesignParameterValue,
  work: DesignWorkV1,
  parameterLookup: ParameterLookup,
): DesignParameterValue | undefined {
  if (typeof cell !== 'string') return cell;
  const text = cell.trim();
  if (parameter.kind === 'text') return cell;
  if (!text) return undefined;
  switch (parameter.kind) {
    case 'boolean':
      if (/^(?:true|yes|on|1)$/iu.test(text)) return true;
      if (/^(?:false|no|off|0)$/iu.test(text)) return false;
      return text;
    case 'range': {
      const number = Number(
        parameter.unit && text.endsWith(parameter.unit)
          ? text.slice(0, -parameter.unit.length)
          : text,
      );
      return Number.isFinite(number) ? number : text;
    }
    case 'enum': {
      const enumLookup = parameterLookup.enums.get(parameter.key);
      if (enumLookup?.exact.has(text)) return text;
      return enumLookup?.folded.get(fold(text)) ?? text;
    }
    case 'mode': {
      const modes = modeLookupOf(work.themeModes);
      if (modes.exact.has(text)) return text;
      return modes.folded.get(fold(text)) ?? text;
    }
    case 'image':
      return { kind: 'asset', assetId: text };
    case 'color':
      return text;
  }
}

/** One `template/apply` row; its title is its first text value, which names the row's variant in the new Work. */
export function designBulkRow(
  record: DesignBulkRecord,
  mapping: DesignBulkMapping,
  work: DesignWorkV1,
): DesignBulkRow {
  const parameterLookup = parameterLookupOf(work.parameters);
  const values: Record<string, DesignParameterValue> = {};
  let title: string | undefined;
  for (const column in mapping) {
    if (!Object.hasOwn(mapping, column)) continue;
    const key = mapping[column];
    const parameter = key === null || key === undefined ? undefined : parameterLookup.byKey.get(key);
    if (!parameter || !Object.hasOwn(record, column)) continue;
    const value = cellValue(parameter, record[column]!, work, parameterLookup);
    if (value === undefined) continue;
    values[parameter.key] = value;
    if (
      title === undefined &&
      parameter.kind === 'text' &&
      typeof value === 'string' &&
      value.trim()
    )
      title = value.trim();
  }
  return title === undefined ? { values } : { title, values };
}
