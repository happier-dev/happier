import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';
import { sameStrictJsonValue } from '../../../json/strictJsonValue.js';
import { SessionSurfaceDeclarativeDocumentV1Schema } from './authoring.js';
import { freezePluginDeclarativeDataNodeV1, isPluginDeclarativeDataNodeV1, type PluginDeclarativeDataNodeV1 } from '../../../plugins/contributions/ui/declarativeDataV1.js';
import type { PluginJsonValueV2 } from '../../../plugins/contributions/jsonSchema.js';

export const WidgetSnapshotMetadataV1Schema = lazyZodSchema(() => z.strictObject({
  asOf: z.iso.datetime(),
  provenance: z.array(z.strictObject({ label: z.string().check(z.trim(), z.minLength(1)), digest: z.optional(z.string().check(z.trim(), z.minLength(1))) })),
  /** Presentation attribution from the posting Action's admitted Account; older snapshots omit it. */
  postedByAccountId: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type WidgetSnapshotMetadataV1 = z.infer<typeof WidgetSnapshotMetadataV1Schema>;

const SNAPSHOT_INERT_NODE_KINDS = new Set(['text', 'status', 'stack', 'group', 'list', 'section', 'item', 'metadata', 'state']);

/** A frozen publication has no Action, plugin binding, Markdown fetch, or hidden data. */
export const WidgetSnapshotDocumentV1Schema = lazyZodSchema(() => SessionSurfaceDeclarativeDocumentV1Schema.check(z.superRefine((document, context) => {
  const pending = [document.root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (isPluginDeclarativeDataNodeV1(node)) {
      if (node.data.kind !== 'value') context.addIssue({ code: 'custom', message: 'A snapshot cannot retain executable data sources' });
      else {
        try {
          if (!sameStrictJsonValue(node, freezePluginDeclarativeDataNodeV1(node, node.data.value))) context.addIssue({ code: 'custom', message: 'A snapshot contains unprojected data' });
        } catch { context.addIssue({ code: 'custom', message: 'Snapshot data is invalid' }); }
      }
    } else if (!SNAPSHOT_INERT_NODE_KINDS.has(node.kind) || (node.kind === 'item' && (node.action !== undefined || node.input !== undefined))) {
      context.addIssue({ code: 'custom', message: 'A snapshot cannot retain executable nodes or bindings' });
    }
    if ('children' in node) pending.push(...node.children);
  }
})));
export type WidgetSnapshotDocumentV1 = z.infer<typeof WidgetSnapshotDocumentV1Schema>;

export const WidgetSnapshotPreviewV1Schema = lazyZodSchema(() => z.strictObject({ v: z.literal(1), document: WidgetSnapshotDocumentV1Schema,
  asOf: WidgetSnapshotMetadataV1Schema.shape.asOf, provenance: WidgetSnapshotMetadataV1Schema.shape.provenance }));
export type WidgetSnapshotPreviewV1 = z.infer<typeof WidgetSnapshotPreviewV1Schema>;

/**
 * The output a person previews before posting: every live data node replaced by the exact frozen
 * node they are looking at (keyed by its document path, `root.children[1]`), executable and fetching
 * nodes left out, an item's Action and input removed. Nothing is read again; a live node with no
 * frozen counterpart makes the whole preview unavailable rather than partly current.
 */
type WidgetSnapshotProjectionInputV1 = Readonly<{
  /** Authored or host-normalized rendered tree; publication is validated below. */
  document: Readonly<{ version: 1; root: unknown }>;
  frozenByPath: ReadonlyMap<string, PluginDeclarativeDataNodeV1>;
  asOf: string;
  provenance: WidgetSnapshotMetadataV1['provenance'];
}>;

type SnapshotTableV1 = Extract<PluginDeclarativeDataNodeV1, { kind: 'table' }>;

export function projectWidgetSnapshotPreviewV1(input: WidgetSnapshotProjectionInputV1): WidgetSnapshotPreviewV1 | null {
  return projectWidgetSnapshotPreview(input);
}

function projectWidgetSnapshotPreview(input: WidgetSnapshotProjectionInputV1,
  prepareTable: (table: SnapshotTableV1) => SnapshotTableV1 = table => table,
): WidgetSnapshotPreviewV1 | null {
  let missing = false;
  const project = (node: unknown, path: string): unknown => {
    // Normalized render trees carry host-only path/order annotations. They
    // locate displayed nodes, but are never part of shared snapshot content.
    const { path: renderedPath, order: _order, ...record } = node as Readonly<Record<string, unknown>> & { kind: string };
    if (isPluginDeclarativeDataNodeV1(record)) {
      const frozen = input.frozenByPath.get(typeof renderedPath === 'string' ? renderedPath : path);
      const snapshot = record.data.kind === 'value'
        ? record.kind === 'table' && frozen?.kind === 'table' ? frozen : freezePluginDeclarativeDataNodeV1(record, record.data.value)
        : frozen;
      if (!snapshot || snapshot.data.kind !== 'value') missing = true;
      return snapshot?.kind === 'table' ? prepareTable(snapshot) : snapshot ?? null;
    }
    if (!SNAPSHOT_INERT_NODE_KINDS.has(record.kind)) return null;
    const { action: _action, input: _input, children, ...rest } = record as Readonly<Record<string, unknown>>;
    const copy: Record<string, unknown> = record.kind === 'item' ? rest : { ...rest, ...(_action === undefined ? {} : { action: _action }), ...(_input === undefined ? {} : { input: _input }) };
    if (Array.isArray(children)) copy.children = children.map((child, index) => project(child, `${path}.children[${index}]`)).filter((child) => child !== null);
    return copy;
  };
  try {
    const root = project(input.document.root, 'root');
    if (missing || root === null) return null;
    const parsed = WidgetSnapshotPreviewV1Schema.safeParse({ v: 1, document: { ...input.document, root }, asOf: input.asOf, provenance: input.provenance });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A shown PDF may carry more rows than a single published widget can hold. Each part still
 * passes the same frozen-document checks and the base preview keeps the table's position. */
export function projectShownReportWidgetV1(input: WidgetSnapshotProjectionInputV1): Readonly<{
  preview: WidgetSnapshotPreviewV1;
  tables: readonly Readonly<{ tableIndex: number; documents: readonly WidgetSnapshotDocumentV1[] }>[];
}> | null {
  const ordinary = projectWidgetSnapshotPreview(input);
  if (ordinary) return { preview: ordinary, tables: [] };

  const tables: { tableIndex: number; documents: WidgetSnapshotDocumentV1[] }[] = [];
  let tableIndex = 0;
  let invalid = false;
  const preview = projectWidgetSnapshotPreview(input, table => {
    const index = tableIndex++;
    if (table.data.kind !== 'value' || !Array.isArray(table.data.value) || table.rows.length !== 0 || !table.data.value.length) return table;

    const withRows = (value: PluginJsonValueV2[]): SnapshotTableV1 => ({ ...table, data: { kind: 'value', value } });
    const documents: WidgetSnapshotDocumentV1[] = [];
    const append = (rows: PluginJsonValueV2[]): boolean => {
      const result = WidgetSnapshotDocumentV1Schema.safeParse({ version: 1, root: withRows(rows) });
      if (result.success) {
        documents.push(result.data);
        return true;
      }
      if (rows.length === 1) return false;
      const middle = Math.floor(rows.length / 2);
      return append(rows.slice(0, middle)) && append(rows.slice(middle));
    };
    if (!append(table.data.value)) invalid = true;
    tables.push({ tableIndex: index, documents });
    return withRows([]);
  });
  return preview && !invalid ? { preview, tables } : null;
}
