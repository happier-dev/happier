import { PluginError } from '@happier-dev/plugin-sdk';
import { growthRowSchema, type GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import type { DaemonDatabase, DaemonDatabaseReadTransaction, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { readJsonPage, SEO_HISTORY_TABLES } from './database.js';
import { pageValues } from './history.js';
import { noindex, type Page } from './crawler.js';
import { growthGscRowV1Schema } from '@happier-dev/plugin-sdk/protocol';

export { SEO_HISTORY_TABLES } from './database.js';
export type SeoHistoryTable = keyof typeof SEO_HISTORY_TABLES;
export const SEO_HISTORY_ORDER = Object.keys(SEO_HISTORY_TABLES) as SeoHistoryTable[];

type SqlColumn = { name: string; pk: number };
type SqlRow = Record<string, DaemonDatabaseValue>;

async function columns(db: DaemonDatabaseReadTransaction, table: SeoHistoryTable) {
    const result = await db.query<SqlColumn>(`PRAGMA table_info(${table})`);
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
    if (!descriptor) throw new PluginError({ code: 'seo_history_table_invalid' });
    const fields = await columns(db, table);
    const keys: readonly string[] = descriptor.key;
    const cursor = parseCursor(after, keys.length);
    const value = `json_object('row',json_object(${fields.map(field => `'${field}',${field}`).join(',')}),
        'key',json_array(${keys.join(',')}))`;
    const page = await readJsonPage<{ row: SqlRow; key: DaemonDatabaseValue[] }>(db, `
        SELECT ${keys.join(',')}, ${value} AS value FROM ${table}
        WHERE ${descriptor.predicate}${cursor ? ` AND (${keys.join(',')}) > (${keys.map(() => '?').join(',')})` : ''}
    `, [siteId, ...(cursor ?? [])], keys.join(','), signal);
    const rows = page.items.map(item => growthRowSchema.parse({ kind: 'seoHistory',
        id: JSON.stringify([SEO_HISTORY_ORDER.indexOf(table), table, ...item.key]), value: { table, row: item.row } }));
    const last = page.items.at(-1);
    return { rows, nextCursor: page.hasMore && last ? JSON.stringify(last.key) : null };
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

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    return value as Record<string, unknown>;
}

function string(value: unknown): string {
    if (typeof value !== 'string') throw new PluginError({ code: 'seo_history_row_invalid' });
    return value;
}

function optionalString(value: unknown): string | null {
    if (value !== null && value !== undefined && typeof value !== 'string') {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    return value ?? null;
}

function number(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new PluginError({ code: 'seo_history_row_invalid' });
    return value;
}

function optionalNumber(value: unknown): number | null {
    return value === null || value === undefined ? null : number(value);
}

function boolean(value: unknown): boolean {
    if (typeof value !== 'boolean') throw new PluginError({ code: 'seo_history_row_invalid' });
    return value;
}

function cloudPage(value: unknown): Page {
    const raw = record(value);
    const schemaTypes = raw.schemaTypes;
    if (!Array.isArray(schemaTypes) || !schemaTypes.every(type => typeof type === 'string')) {
        throw new PluginError({ code: 'seo_history_row_invalid' });
    }
    return {
        url: string(raw.url), statusCode: optionalNumber(raw.statusCode), fetchError: optionalString(raw.fetchError),
        redirectUrl: optionalString(raw.redirectUrl), title: optionalString(raw.title),
        metaDescription: optionalString(raw.metaDescription), canonicalUrl: optionalString(raw.canonicalUrl),
        h1: optionalString(raw.h1), robotsMeta: optionalString(raw.robotsMeta), inSitemap: boolean(raw.inSitemap),
        ogTitle: optionalString(raw.ogTitle), ogDescription: optionalString(raw.ogDescription),
        ogImage: optionalString(raw.ogImage), schemaTypes, jsonLd: string(raw.jsonLd) as Page['jsonLd'],
        canonicalStatus: optionalNumber(raw.canonicalStatus), ttfbMs: optionalNumber(raw.ttfbMs),
        fetchedAt: number(raw.fetchedAt),
        ...(raw.analysis === undefined ? {} : { analysis: raw.analysis as Page['analysis'] }),
    };
}

function nativeRow(item: GrowthRow, siteId: string): { table: SeoHistoryTable; row: SqlRow } | null {
    if (item.kind === 'crawl') {
        const header = record(item.value.header);
        const summary = record(item.value.summary);
        return { table: 'crawls', row: {
            id: item.id, site_id: siteId, graph_observed: 1, trigger: string(header.trigger),
            environment_id: optionalString(header.environmentId), deployment_id: optionalString(header.deploymentId),
            receipt_revision: optionalNumber(header.receiptRevision), deployment_observed_at: optionalNumber(header.deploymentObservedAt),
            commit_sha: optionalString(header.commitSha), serving_url: string(header.servingUrl),
            discovery: optionalString(summary.discovery), sitemap_status: optionalString(summary.sitemapStatus),
            truncated: Number(boolean(summary.truncated)), state: string(summary.state),
            failure_code: optionalString(summary.failureCode), started_at: number(header.startedAt),
            finished_at: optionalNumber(header.finishedAt), pages_total: number(summary.pagesTotal),
            pages_2xx: 0, pages_3xx: 0, pages_4xx: 0, pages_5xx: 0, pages_fetch_error: 0,
            pages_noindex: 0, robots: JSON.stringify(summary.robots ?? null), llms: JSON.stringify(summary.llms ?? null),
        } };
    }
    if (item.kind === 'crawlPage') {
        const page = cloudPage(item.value.page);
        if (item.id !== JSON.stringify([item.value.crawlId, page.url])) {
            throw new PluginError({ code: 'seo_history_row_invalid' });
        }
        return { table: 'crawl_pages', row: pageValues(item.value.crawlId, page) };
    }
    if (item.kind === 'crawlLink') {
        if (item.id !== JSON.stringify([item.value.crawlId, item.value.sourceUrl, item.value.targetUrl])) {
            throw new PluginError({ code: 'seo_history_row_invalid' });
        }
        return { table: 'crawl_links', row: { crawl_id: item.value.crawlId,
            source_url: item.value.sourceUrl, target_url: item.value.targetUrl } };
    }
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
            incomplete: 0, synced_at: syncedAt,
        } };
    }
    return null;
}

export async function importGrowthHistoryPage(db: DaemonDatabase, siteId: string, rows: readonly GrowthRow[],
    signal: AbortSignal): Promise<void> {
    const parsed = rows.map(row => growthRowSchema.parse(row));
    const tableColumns = new Map<SeoHistoryTable, string[]>();
    await db.transaction(async tx => {
        for (const item of parsed) {
            const normalized = item.kind === 'seoHistory'
                ? { table: item.value.table as SeoHistoryTable, row: asSqlRow(item.value.row) }
                : nativeRow(item, siteId);
            if (!normalized) continue;
            const { table, row } = normalized;
            const descriptor = SEO_HISTORY_TABLES[table];
            if (!descriptor) throw new PluginError({ code: 'seo_history_table_invalid' });
            const keys: readonly string[] = descriptor.key;
            if (item.kind === 'seoHistory' && item.id !== JSON.stringify([SEO_HISTORY_ORDER.indexOf(table), table, ...keys.map(key => row[key])])) {
                throw new PluginError({ code: 'seo_history_row_invalid' });
            }
            if ('site_id' in row && row.site_id !== siteId) throw new PluginError({ code: 'seo_history_site_mismatch' });
            if (!('site_id' in row)) {
                const [owner] = await tx.query<{ site_id: string }>('SELECT site_id FROM crawls WHERE id=?', [row.crawl_id]);
                if (owner?.site_id !== siteId) throw new PluginError({ code: 'seo_history_site_mismatch' });
            }
            let fields = tableColumns.get(table);
            if (!fields) {
                fields = await columns(tx, table);
                tableColumns.set(table, fields);
            }
            if (fields.some(field => !(field in row)) || Object.keys(row).some(field => !fields.includes(field))) {
                throw new PluginError({ code: 'seo_history_row_invalid' });
            }
            const update = fields.filter(field => !keys.includes(field));
            await tx.execute(`INSERT INTO ${table} (${fields.join(',')}) VALUES (${fields.map(() => '?').join(',')})
                ON CONFLICT (${keys.join(',')}) ${update.length
                    ? `DO UPDATE SET ${update.map(field => `${field}=excluded.${field}`).join(',')}` : 'DO NOTHING'}`,
            fields.map(field => row[field]), { signal });
        }
    }, { signal });
}

/** Recompute the SEO-owned page classifications once all Cloud detail pages are present. */
export async function finalizeGrowthHistoryImport(db: DaemonDatabase, siteId: string, signal: AbortSignal) {
    let afterId = '';
    for (;;) {
        const page = await readJsonPage<{ id: string }>(db, `
            SELECT id,json_object('id',id) AS value FROM crawls WHERE site_id=? AND id>?
        `, [siteId, afterId], 'id', signal);
        for (const { id } of page.items) {
            const [counts] = await db.query<{ pages_total: number; pages_2xx: number; pages_3xx: number;
                pages_4xx: number; pages_5xx: number; pages_fetch_error: number }>(`
                SELECT count(*) AS pages_total,
                    coalesce(sum(status_code BETWEEN 200 AND 299),0) AS pages_2xx,
                    coalesce(sum(status_code BETWEEN 300 AND 399),0) AS pages_3xx,
                    coalesce(sum(status_code BETWEEN 400 AND 499),0) AS pages_4xx,
                    coalesce(sum(status_code BETWEEN 500 AND 599),0) AS pages_5xx,
                    coalesce(sum(fetch_error IS NOT NULL),0) AS pages_fetch_error
                FROM crawl_pages WHERE crawl_id=?`, [id], { signal });
            if (!counts) throw new PluginError({ code: 'seo_history_schema_unavailable' });
            let noindexCount = 0;
            let afterUrl = '';
            for (;;) {
                const robots = await readJsonPage<{ url: string; robotsMeta: string | null }>(db, `
                    SELECT url,json_object('url',url,'robotsMeta',robots_meta) AS value
                    FROM crawl_pages WHERE crawl_id=? AND url>?
                `, [id, afterUrl], 'url', signal);
                noindexCount += robots.items.filter(row => noindex(row.robotsMeta)).length;
                if (!robots.hasMore) break;
                afterUrl = robots.items.at(-1)!.url;
            }
            await db.execute(`UPDATE crawls SET pages_total=?,pages_2xx=?,pages_3xx=?,pages_4xx=?,pages_5xx=?,
                pages_fetch_error=?,pages_noindex=? WHERE id=? AND site_id=?`, [
                counts.pages_total, counts.pages_2xx, counts.pages_3xx, counts.pages_4xx, counts.pages_5xx,
                counts.pages_fetch_error, noindexCount, id, siteId,
            ], { signal });
        }
        if (!page.hasMore) return;
        afterId = page.items.at(-1)!.id;
    }
}
