import { PluginError } from '@happier-dev/plugin-sdk';
import { MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/plugin-sdk/actions/external-action-limits';
import { growthGscRowV1Schema, growthRowSchema, type GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import type { DaemonDatabase, DaemonDatabaseReadTransaction, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { insertSeoRows, readJsonPage, SEO_HISTORY_ORDER, SEO_HISTORY_TABLES, type SeoHistoryTable } from './database.js';
import { readCloudCrawlRow, seoHistoryRowId } from './crawlRepository.js';

export { finalizeGrowthHistoryImport } from './crawlRepository.js';
export { SEO_HISTORY_TABLES } from './database.js';
export type { SeoHistoryTable } from './database.js';

type SqlColumn = { name: string };
type SqlRow = Record<string, DaemonDatabaseValue>;

async function columns(db: DaemonDatabaseReadTransaction, table: SeoHistoryTable) {
    const result = await db.query<SqlColumn>(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`);
    if (!result.length || result.some(column => !/^[a-z_][a-z0-9_]*$/.test(column.name))) {
        throw new PluginError({ code: 'seo_history_schema_unavailable' });
    }
    return result.map(column => column.name);
}

function parseCursor(after: string | null, size: number): DaemonDatabaseValue[] | null {
    if (after === null) return null;
    try {
        const values = JSON.parse(after) as unknown;
        if (Array.isArray(values) && values.length === size
            && values.every(value => typeof value === 'string' || typeof value === 'number')) return values;
    } catch { /* Invalid caller cursor. */ }
    throw new PluginError({ code: 'seo_history_cursor_invalid' });
}

export async function exportSiteHistoryPage(db: DaemonDatabase, siteId: string, table: SeoHistoryTable,
    after: string | null, signal: AbortSignal): Promise<{ rows: GrowthRow[]; nextCursor: string | null }> {
    const descriptor = SEO_HISTORY_TABLES[table];
    if (!Object.hasOwn(SEO_HISTORY_TABLES, table)) throw new PluginError({ code: 'seo_history_table_invalid' });
    const fields = await columns(db, table);
    const keys: readonly string[] = descriptor.key;
    let cursor = parseCursor(after, keys.length);
    let nextCursor = after;
    const value = `json_object('row',json_object(${fields.map(field => `'${field}',${field}`).join(',')}),
        'key',json_array(${keys.join(',')}))`;
    const rows: GrowthRow[] = [];
    // The result rides inside the daemon Action reply. The inner SQLite reads keep their per-query budget.
    let bytes = Buffer.byteLength('{"ok":true,"result":{"rows":[],"nextCursor":}}');
    for (;;) {
        const page = await readJsonPage<{ row: SqlRow; key: DaemonDatabaseValue[] }>(db, `
            SELECT ${keys.join(',')}, ${value} AS value FROM ${table}
            WHERE ${descriptor.predicate}${cursor ? ` AND (${keys.join(',')}) > (${keys.map(() => '?').join(',')})` : ''}
        `, [siteId, ...(cursor ?? [])], keys.join(','), signal);
        const batch = page.items.map(item => growthRowSchema.parse({ kind: 'seoHistory',
            id: seoHistoryRowId(table, ...item.key), value: { table, row: item.row } }));
        const batchBytes = batch.reduce((total, row) => total + Buffer.byteLength(JSON.stringify(row)) + 1, 0)
            - Number(rows.length === 0 && batch.length > 0);
        const last = page.items.at(-1);
        const next = page.hasMore && last ? JSON.stringify(last.key) : null;
        if (rows.length && bytes + batchBytes + Buffer.byteLength(JSON.stringify(next)) > MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES) {
            return { rows, nextCursor };
        }
        rows.push(...batch);
        if (!page.hasMore || !last) return { rows, nextCursor: null };
        bytes += batchBytes;
        cursor = last.key;
        nextCursor = next;
    }
}

function asSqlRow(value: unknown): SqlRow {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    const row = value as Record<string, unknown>;
    if (Object.values(row).some(value => value !== null && typeof value !== 'string' && typeof value !== 'number')) {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    return row as SqlRow;
}

function nativeRow(item: GrowthRow, siteId: string): { table: SeoHistoryTable; row: SqlRow } | null {
    const crawl = readCloudCrawlRow(item, siteId);
    if (crawl) return { table: crawl.table, row: asSqlRow(crawl.row) };
    if (item.kind === 'gscDay' || item.kind === 'gscDimension') {
        const row = growthGscRowV1Schema.parse(item);
        if (row.kind === 'gscDay') {
            const value = row.value;
            const syncedAt = value.syncedAt ?? Date.now(); // Legacy Cloud rows acquire import-time provenance.
            return { table: 'search_daily', row: {
            site_id: siteId, source: 'gsc', property: value.property, date: value.date,
            clicks: value.clicks, impressions: value.impressions, ctr: value.ctr,
            position: value.position, synced_at: syncedAt,
            } };
        }
        const value = row.value;
        const syncedAt = value.syncedAt ?? Date.now();
        return { table: 'search_dimensions', row: {
            site_id: siteId, source: 'gsc', property: value.property, dimension: value.dimension,
            key: value.key, clicks: value.clicks, impressions: value.impressions, ctr: value.ctr,
            position: value.position, window_start: value.windowStart, window_end: value.windowEnd,
            incomplete: value.incomplete ? 1 : 0, synced_at: syncedAt,
        } };
    }
    return null;
}

export async function importGrowthHistoryPage(db: DaemonDatabase, siteId: string, rows: readonly GrowthRow[],
    signal: AbortSignal): Promise<void> {
    const parsed = rows.map(row => growthRowSchema.parse(row));
    const tableOrderIndex = new Map<SeoHistoryTable, number>(SEO_HISTORY_ORDER.map((table, index) => [table, index]));
    const tableMeta = new Map<SeoHistoryTable, Readonly<{
        fields: readonly string[];
        fieldSet: ReadonlySet<string>;
        target: string;
        conflict: string;
    }>>();
    const crawlOwnerById = new Map<DaemonDatabaseValue, string | undefined>();
    await db.transaction(async tx => {
        let pendingTable: SeoHistoryTable | null = null;
        let pendingRows: Array<readonly (string | number | null)[]> = [];
        async function flushPending() {
            if (pendingTable === null || pendingRows.length === 0) return;
            const meta = tableMeta.get(pendingTable)!;
            const batch = pendingRows;
            pendingRows = [];
            await insertSeoRows(tx, meta.target, batch, signal, meta.conflict);
        }
        for (const item of parsed) {
            const normalized = item.kind === 'seoHistory'
                ? { table: item.value.table as SeoHistoryTable, row: asSqlRow(item.value.row) }
                : nativeRow(item, siteId);
            if (!normalized) continue;
            const { table, row } = normalized;
            if (!Object.hasOwn(SEO_HISTORY_TABLES, table)) throw new PluginError({ code: 'seo_history_table_invalid' });
            const descriptor = SEO_HISTORY_TABLES[table];
            const keys: readonly string[] = descriptor.key;
            if (item.kind === 'seoHistory' && item.id !== JSON.stringify([tableOrderIndex.get(table) ?? -1, table, ...keys.map(key => row[key])])) {
                throw new PluginError({ code: 'seo_history_row_invalid' });
            }
            if (pendingTable !== null && pendingTable !== table) {
                await flushPending();
            }
            if ('site_id' in row && row.site_id !== siteId) throw new PluginError({ code: 'seo_history_site_mismatch' });
            if (!('site_id' in row)) {
                const crawlId = row.crawl_id;
                let ownerSiteId: string | undefined;
                if (crawlOwnerById.has(crawlId)) {
                    ownerSiteId = crawlOwnerById.get(crawlId);
                } else {
                    const [owner] = await tx.query<{ site_id: string }>('SELECT site_id FROM crawls WHERE id=?', [crawlId]);
                    ownerSiteId = owner?.site_id;
                    crawlOwnerById.set(crawlId, ownerSiteId);
                }
                if (ownerSiteId !== siteId) throw new PluginError({ code: 'seo_history_site_mismatch' });
            }
            let meta = tableMeta.get(table);
            if (!meta) {
                const fields = await columns(tx, table);
                const keySet = new Set(keys);
                const update = fields.filter(field => !keySet.has(field));
                meta = {
                    fields,
                    fieldSet: new Set(fields),
                    target: `${table} (${fields.join(',')})`,
                    conflict: `ON CONFLICT (${keys.join(',')}) ${update.length
                        ? `DO UPDATE SET ${update.map(field => `${field}=excluded.${field}`).join(',')}` : 'DO NOTHING'}`,
                };
                tableMeta.set(table, meta);
            }
            const rowKeys = Object.keys(row);
            if (rowKeys.length !== meta.fields.length || rowKeys.some(field => !meta.fieldSet.has(field))) {
                throw new PluginError({ code: 'seo_history_row_invalid' });
            }
            if (table === 'crawls' && 'id' in row) {
                crawlOwnerById.delete(row.id);
            }
            pendingTable = table;
            pendingRows.push(meta.fields.map(field => row[field] as string | number | null));
        }
        await flushPending();
    }, { signal });
}
