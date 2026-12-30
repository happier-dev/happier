import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { encodeBase64, readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { UsageQuerySchema, normalizeUsageQuery } from '../inputs/usageQuery.js';
import { UsageAnalyticsQueryResponseSchema, UsageQueryAccountingSchema } from './usageAnalyticsContracts.js';

export const UsageExportFieldSchema = lazyZodSchema(() => z.keyof(z.omit(UsageAnalyticsQueryResponseSchema,
  { v: true, summary: true, sessionIds: true, sessionMembership: true })));
export const UsageExportInputSchema = lazyZodSchema(() => z.strictObject({
  query: UsageQuerySchema, format: z.enum(['json', 'csv', 'text']), fields: z.array(UsageExportFieldSchema).check(z.minLength(1)),
}));
export type UsageExportInput = z.infer<typeof UsageExportInputSchema>;
export const USAGE_EXPORT_FORMATS = {
  json: { mediaType: 'application/json', extension: 'json' },
  csv: { mediaType: 'text/csv', extension: 'csv' },
  text: { mediaType: 'text/plain', extension: 'txt' },
} as const;

/** File bytes only: no path, upload destination, clipboard effect or public URL. */
export const UsageFileResultSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), mediaType: z.string().check(z.trim(), z.minLength(1)),
  fileName: z.string().check(z.minLength(1), z.refine(name => name !== '.' && name !== '..' && !/[\\/\u0000-\u001f\u007f]/.test(name), 'Unsafe display name')),
  base64: z.string().check(z.refine(value => readCanonicalPaddedBase64DecodedLength(value) !== null, 'Invalid base64')),
  fields: z.array(z.union([UsageExportFieldSchema, z.enum(['resets', 'renewals'])])).check(z.minLength(1)), asOfMs: z.nullable(z.number().check(z.int(), z.minimum(0))),
}));
export type UsageFileResult = z.infer<typeof UsageFileResultSchema>;

export function formatUsageExportFileTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/** Shared file-result encoding for already-authorized usage document serializers. */
export function buildUsageTextFileResult(input: Readonly<Omit<UsageFileResult, 'v' | 'base64'> & { content: string }>): UsageFileResult {
  const { content, ...metadata } = input;
  return UsageFileResultSchema.parse({ v: 1, ...metadata, base64: encodeBase64(new TextEncoder().encode(content)) });
}

/** Protect text from spreadsheet formula interpretation before applying CSV quoting. */
export function escapeUsageCsvField(value: string | number): string {
  if (typeof value === 'number') return String(value);
  const text = /^[=+@\t\r-]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatUsageCsvRow(row: readonly (string | number)[]): string {
  return row.map(escapeUsageCsvField).join(',') + '\n';
}

export function buildUsageCsvDocument(rows: readonly (readonly (string | number)[])[]): string {
  return rows.length ? rows.map(formatUsageCsvRow).join('') : '\n';
}

type UsageAccounting = z.infer<typeof UsageQueryAccountingSchema>;
type UsageExportMetadata = Omit<UsageFileResult, 'v' | 'base64'>;
export type UsageExportDocument = Readonly<UsageExportMetadata & { bytes(): Iterable<Uint8Array> }>;

/** The accounting and query schemas guarantee plain JSON data. Preserve native JSON's property order and escaping. */
function* jsonParts(value: unknown, pretty: boolean, depth = 0): Generator<string> {
  if (value === null || typeof value !== 'object') {
    yield JSON.stringify(value) ?? 'null';
    return;
  }
  const array = Array.isArray(value);
  let first = true;
  yield array ? '[' : '{';
  // Arrays can contain the entire population. Iterate indices without copying them.
  const entries = array ? value.entries() : Object.entries(value);
  for (const [key, child] of entries) {
    if (!array && child === undefined) continue;
    if (!first) yield ',';
    if (pretty) yield '\n' + '  '.repeat(depth + 1);
    if (!array) yield JSON.stringify(key) + (pretty ? ': ' : ':');
    yield* jsonParts(child, pretty, depth + 1);
    first = false;
  }
  if (!first && pretty) yield '\n' + '  '.repeat(depth);
  yield array ? ']' : '}';
}

function* usageDocumentParts(request: UsageExportInput, accounting: UsageAccounting, fields: UsageExportInput['fields'],
  asOfMs: number | null): Generator<string> {
  const coverageReason = fields.includes('totals') && !fields.includes('coverage')
    ? accounting.coverage?.reasons.find(reason => reason === 'incomplete_history') : undefined;
  if (request.format === 'json') {
    const selected = Object.fromEntries(fields.map(field => [field, accounting[field]]));
    yield* jsonParts({ v: 1, query: normalizeUsageQuery(request.query), fields, asOfMs, coverageReason, accounting: selected }, true);
  } else if (request.format === 'csv') {
    yield formatUsageCsvRow(['costBasis', 'field', 'index', 'value']);
    if (coverageReason) yield formatUsageCsvRow([request.query.costBasis, 'coverageReason', 0, JSON.stringify(coverageReason)]);
    for (const field of fields) {
      const section = accounting[field];
      const values = Array.isArray(section) ? section : [section];
      for (const [index, item] of values.entries()) {
        yield formatUsageCsvRow([request.query.costBasis, field, index, item === undefined ? '' : JSON.stringify(item)]);
      }
    }
  } else {
    yield `costBasis: ${request.query.costBasis}\n`;
    if (coverageReason) yield `coverageReason: ${coverageReason}\n`;
    for (const field of fields) {
      yield `${field}: `;
      if (accounting[field] === undefined) yield 'unavailable';
      else yield* jsonParts(accounting[field], false);
      yield '\n';
    }
  }
}

function* encodeUsageParts(parts: Iterable<string>): Generator<Uint8Array> {
  const encoder = new TextEncoder();
  const chunkUnits = 64 * 1024;
  let pending = '';
  for (const part of parts) {
    let offset = 0;
    while (pending.length + part.length - offset > chunkUnits) {
      let boundary = offset + chunkUnits - pending.length;
      const last = part.charCodeAt(boundary - 1);
      // A boundary inside a Unicode pair would encode two replacement characters.
      if (boundary > offset && last >= 0xd800 && last <= 0xdbff) boundary--;
      yield encoder.encode(pending + part.slice(offset, boundary));
      pending = '';
      offset = boundary;
    }
    pending += part.slice(offset);
  }
  if (pending) yield encoder.encode(pending);
}

function usageDocument(input: UsageExportInput, accounting: UsageAccounting, asOfMs: number | null) {
  const request = UsageExportInputSchema.parse(input);
  const fields = [...new Set(request.fields)];
  const { extension, mediaType } = USAGE_EXPORT_FORMATS[request.format];
  const metadata = { mediaType, fileName: asOfMs === null ? `usage.${extension}` : `usage-${asOfMs}.${extension}`, fields, asOfMs };
  return { metadata, parts: () => usageDocumentParts(request, accounting, fields, asOfMs) };
}

/** A local host consumes the same bytes from the parsed, admitted accounting snapshot. */
export function prepareUsageExportDocument(request: UsageExportInput, accounting: UsageAccounting, asOfMs: number | null): UsageExportDocument {
  const { metadata, parts } = usageDocument(request, accounting, asOfMs);
  return { ...metadata, bytes: () => encodeUsageParts(parts()) };
}

/** Action clients expecting the v1 envelope retain the base64 file result. */
export function buildUsageFileResult(input: UsageExportInput, value: UsageAccounting, asOfMs: number | null): UsageFileResult {
  const { metadata, parts } = usageDocument(input, UsageQueryAccountingSchema.parse(value), asOfMs);
  let content = '';
  for (const part of parts()) content += part;
  return buildUsageTextFileResult({ ...metadata, content });
}
