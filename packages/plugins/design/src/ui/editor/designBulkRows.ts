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
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else quoted = false;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (quoted) throw new Error('A quoted value is never closed.');
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  // A blank line is no record.
  return rows.filter((cells) => cells.length > 1 || cells[0] !== '');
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
  if (!trimmed) throw new Error('There are no rows to use.');
  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('The JSON could not be read.');
    }
    if (!Array.isArray(parsed) || !parsed.every(isRecord))
      throw new Error('Use a JSON list of objects, one per row.');
    if (!parsed.length) throw new Error('There are no rows to use.');
    const columns = [
      ...new Set(parsed.flatMap((record) => Object.keys(record))),
    ];
    return { name, columns, records: parsed };
  }
  const [header, ...body] = parseCsv(trimmed);
  const columns = header!.map((column) => column.trim());
  if (columns.some((column) => !column))
    throw new Error('Every column needs a name in the first row.');
  if (new Set(columns).size !== columns.length)
    throw new Error('Two columns share a name in the first row.');
  if (!body.length)
    throw new Error('There are no rows under the column names.');
  const records = body.map((cells, index) => {
    if (cells.length > columns.length)
      throw new Error(
        `Row ${index + 1} has more values than there are columns.`,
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

/** Each column to the parameter with its key (or, failing that, its label); the rest are not used. */
export function designBulkMapping(
  columns: readonly string[],
  parameters: readonly DesignParameterV1[],
): DesignBulkMapping {
  const taken = new Set<string>();
  const pick = (column: string) => {
    const match =
      parameters.find((parameter) => parameter.key === column) ??
      parameters.find((parameter) => fold(parameter.key) === fold(column)) ??
      parameters.find((parameter) => fold(parameter.label) === fold(column));
    if (!match || taken.has(match.key)) return null;
    taken.add(match.key);
    return match.key;
  };
  return Object.fromEntries(columns.map((column) => [column, pick(column)]));
}

/** A cell's text as its parameter's value where the text says it plainly; anything else goes to the owner as written. */
function cellValue(
  parameter: DesignParameterV1,
  cell: DesignParameterValue,
  work: DesignWorkV1,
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
    case 'enum':
      return (
        parameter.options.find((option) => option === text) ??
        parameter.options.find((option) => fold(option) === fold(text)) ??
        text
      );
    case 'mode':
      return (
        work.themeModes.find((mode) => mode.id === text)?.id ??
        work.themeModes.find(
          (mode) =>
            fold(mode.name) === fold(text) ||
            mode.kind === fold(text),
        )?.id ??
        text
      );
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
  const parameters = new Map(
    work.parameters?.map((parameter) => [parameter.key, parameter]),
  );
  const values: Record<string, DesignParameterValue> = {};
  let title: string | undefined;
  for (const [column, key] of Object.entries(mapping)) {
    const parameter = key === null ? undefined : parameters.get(key);
    if (!parameter || !Object.hasOwn(record, column)) continue;
    const value = cellValue(parameter, record[column]!, work);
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
