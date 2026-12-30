import type { PluginDaemonDatabaseDefinition, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabaseReadTransaction,
    type DaemonDatabaseTransaction, type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';

export const seoDatabase = {
    migrations: [{
        version: 1, id: 'seo-initial',
        async up(tx) {
            await tx.execute(`CREATE TABLE crawls (
                id TEXT PRIMARY KEY NOT NULL, site_id TEXT NOT NULL, trigger TEXT NOT NULL,
                environment_id TEXT, deployment_id TEXT, receipt_revision INTEGER, deployment_observed_at INTEGER, commit_sha TEXT, serving_url TEXT NOT NULL,
                discovery TEXT, sitemap_status TEXT, truncated INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL, failure_code TEXT,
                started_at INTEGER NOT NULL, finished_at INTEGER, pages_total INTEGER NOT NULL DEFAULT 0,
                pages_2xx INTEGER NOT NULL DEFAULT 0, pages_3xx INTEGER NOT NULL DEFAULT 0, pages_4xx INTEGER NOT NULL DEFAULT 0,
                pages_5xx INTEGER NOT NULL DEFAULT 0, pages_fetch_error INTEGER NOT NULL DEFAULT 0, pages_noindex INTEGER NOT NULL DEFAULT 0,
                robots TEXT, llms TEXT
            )`);
            await tx.execute('CREATE INDEX crawls_site_started ON crawls(site_id, started_at DESC, id DESC)');
            await tx.execute('CREATE INDEX crawls_deployment ON crawls(deployment_id)');
            await tx.execute(`CREATE TABLE crawl_pages (
                crawl_id TEXT NOT NULL REFERENCES crawls(id) ON DELETE CASCADE, url TEXT NOT NULL, status_code INTEGER,
                fetch_error TEXT, redirect_url TEXT, title TEXT, meta_description TEXT, canonical_url TEXT, h1 TEXT, robots_meta TEXT,
                in_sitemap INTEGER NOT NULL, og_title TEXT, og_description TEXT, og_image TEXT, schema_types TEXT NOT NULL,
                json_ld TEXT NOT NULL, canonical_status INTEGER, ttfb_ms INTEGER, fetched_at INTEGER NOT NULL,
                PRIMARY KEY(crawl_id, url)
            )`);
            await tx.execute('CREATE INDEX crawl_pages_fetched ON crawl_pages(fetched_at)');
            await tx.execute(`CREATE TABLE gsc_daily (
                site_id TEXT NOT NULL, date TEXT NOT NULL, clicks REAL NOT NULL, impressions REAL NOT NULL,
                ctr REAL NOT NULL, position REAL NOT NULL, synced_at INTEGER NOT NULL, PRIMARY KEY(site_id, date)
            ) WITHOUT ROWID`);
            await tx.execute(`CREATE TABLE gsc_dimensions (
                site_id TEXT NOT NULL, dimension TEXT NOT NULL, key TEXT NOT NULL, clicks REAL NOT NULL, impressions REAL NOT NULL,
                ctr REAL NOT NULL, position REAL NOT NULL, window_start TEXT NOT NULL, window_end TEXT NOT NULL,
                incomplete INTEGER NOT NULL, synced_at INTEGER NOT NULL, PRIMARY KEY(site_id, dimension, key)
            ) WITHOUT ROWID`);
        },
    }, {
        version: 2, id: 'seo-crawl-graph',
        async up(tx) {
            await tx.execute('ALTER TABLE crawls ADD COLUMN graph_observed INTEGER NOT NULL DEFAULT 0');
            await tx.execute('ALTER TABLE crawl_pages ADD COLUMN analysis TEXT');
            await tx.execute(`CREATE TABLE crawl_links (
                crawl_id TEXT NOT NULL REFERENCES crawls(id) ON DELETE CASCADE,
                source_url TEXT NOT NULL, target_url TEXT NOT NULL,
                PRIMARY KEY(crawl_id, source_url, target_url)
            ) WITHOUT ROWID`);
        },
    }, {
        version: 3, id: 'seo-speed-and-indexnow',
        async up(tx) {
            await tx.execute(`CREATE TABLE cwv_crux_weekly (
                site_id TEXT NOT NULL, scope TEXT NOT NULL, location TEXT NOT NULL, form_factor TEXT NOT NULL,
                period_start TEXT NOT NULL, period_end TEXT NOT NULL, lcp REAL, inp REAL, cls REAL, ttfb REAL,
                PRIMARY KEY(site_id,scope,location,form_factor,period_end)
            ) WITHOUT ROWID`);
            await tx.execute(`CREATE TABLE cwv_lab_runs (
                id TEXT PRIMARY KEY NOT NULL, site_id TEXT NOT NULL, url TEXT NOT NULL, source TEXT NOT NULL,
                strategy TEXT NOT NULL, deploy_id TEXT, observed_at INTEGER NOT NULL, value TEXT NOT NULL
            )`);
            await tx.execute('CREATE INDEX cwv_lab_target ON cwv_lab_runs(site_id,url,observed_at DESC,id DESC)');
            await tx.execute(`CREATE TABLE indexnow_results (
                site_id TEXT NOT NULL, deployment_id TEXT NOT NULL, host TEXT NOT NULL, result TEXT NOT NULL,
                PRIMARY KEY(site_id,deployment_id,host)
            ) WITHOUT ROWID`);
        },
    }, {
        version: 4, id: 'seo-search-sources',
        async up(tx) {
            await tx.execute(`CREATE TABLE search_daily (
                site_id TEXT NOT NULL, source TEXT NOT NULL, property TEXT NOT NULL, date TEXT NOT NULL,
                clicks REAL NOT NULL, impressions REAL NOT NULL, ctr REAL, position REAL, synced_at INTEGER NOT NULL,
                PRIMARY KEY(site_id,source,property,date)
            ) WITHOUT ROWID`);
            await tx.execute(`CREATE TABLE search_dimensions (
                site_id TEXT NOT NULL, source TEXT NOT NULL, property TEXT NOT NULL, dimension TEXT NOT NULL, key TEXT NOT NULL,
                clicks REAL NOT NULL, impressions REAL NOT NULL, ctr REAL, position REAL,
                window_start TEXT NOT NULL, window_end TEXT NOT NULL, incomplete INTEGER NOT NULL, synced_at INTEGER NOT NULL,
                PRIMARY KEY(site_id,source,property,dimension,key,window_start,window_end)
            ) WITHOUT ROWID`);
            await tx.execute('CREATE INDEX search_dimensions_window ON search_dimensions(site_id,source,property,dimension,window_end DESC)');
            const size = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumAffectedRows;
            for (const [from, to, fields, order] of [
                ['gsc_daily', 'search_daily', 'date,clicks,impressions,ctr,position,synced_at', 'site_id,date'],
                ['gsc_dimensions', 'search_dimensions', 'dimension,key,clicks,impressions,ctr,position,window_start,window_end,incomplete,synced_at', 'site_id,dimension,key'],
            ] as const) {
                for (let offset = 0;; offset += size) {
                    const { changes } = await tx.execute(`INSERT INTO ${to} SELECT site_id,'gsc','',${fields}
                        FROM ${from} ORDER BY ${order} LIMIT ? OFFSET ?`, [size, offset]);
                    if (changes < size) break;
                }
                await tx.execute(`DROP TABLE ${from}`);
            }
        },
    }],
    incumbentQueryFixture: { id: 'seo-read-history', async run(tx) {
        const signal = new AbortController().signal;
        const [latest] = await tx.query<{ id: string; site_id: string }>('SELECT id, site_id FROM crawls ORDER BY started_at DESC LIMIT 1');
        const site = latest?.site_id ?? '';
        const crawl = latest?.id ?? '';
        const [header] = await tx.query<{ previousId: string | null }>(DIFF_HEADER_SQL, [site, crawl], { signal });
        const previous = header?.previousId ?? '';
        await readJsonPage(tx, DIFF_PAGE_SQL, [previous, crawl, '', crawl, previous, ''], 'url', signal);
        await tx.query(GSC_LATEST_FINAL_SQL, [site, ''], { signal });
        await readJsonPage(tx, GSC_DAILY_SQL, [site, '', null, null], 'date DESC', signal);
        await readJsonPage(tx, GSC_DIMENSION_SQL, [site, '', 'query', null, null, null], 'key', signal);
        await readJsonPage(tx, GSC_UNOBSERVED_SQL, [site, '', null, null, ''], 'url', signal);
        await readJsonPage(tx, GSC_DEPLOYS_SQL, [site, null, null, null], 'started_at, id', signal);
    } },
    retention: [{ table: 'crawl_pages', timeColumn: 'fetched_at', changeKeyColumn: 'crawl_id' }],
} satisfies PluginDaemonDatabaseDefinition;

export function openSeoDatabase(context: PluginInvocationContext) {
    return context.services.storage.daemon.database('seo', { ...seoDatabase, signal: context.signal });
}

/** Local history is transferred in this dependency order and deleted in reverse order. */
export const SEO_HISTORY_TABLES = {
    crawls: { key: ['id'], predicate: 'site_id=?' },
    crawl_pages: { key: ['crawl_id', 'url'], predicate: 'crawl_id IN (SELECT id FROM crawls WHERE site_id=?)' },
    crawl_links: { key: ['crawl_id', 'source_url', 'target_url'], predicate: 'crawl_id IN (SELECT id FROM crawls WHERE site_id=?)' },
    cwv_crux_weekly: { key: ['site_id', 'scope', 'location', 'form_factor', 'period_end'], predicate: 'site_id=?' },
    cwv_lab_runs: { key: ['id'], predicate: 'site_id=?' },
    indexnow_results: { key: ['site_id', 'deployment_id', 'host'], predicate: 'site_id=?' },
    search_daily: { key: ['site_id', 'source', 'property', 'date'], predicate: 'site_id=?' },
    search_dimensions: { key: ['site_id', 'source', 'property', 'dimension', 'key', 'window_start', 'window_end'], predicate: 'site_id=?' },
} as const;

export type SeoHistoryTable = keyof typeof SEO_HISTORY_TABLES;
export const SEO_HISTORY_ORDER = Object.keys(SEO_HISTORY_TABLES) as SeoHistoryTable[];

export const historyImportProgressKey = (siteId: string) => `history-import:${siteId}`;

export async function deleteSiteHistory(siteId: string, context: PluginInvocationContext) {
    const db = await openSeoDatabase(context);
    const { signal } = context;
    const limit = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumAffectedRows;
    await db.transaction(async tx => {
        for (const table of [...SEO_HISTORY_ORDER].reverse()) {
            const { key, predicate } = SEO_HISTORY_TABLES[table];
            const tuple = `(${key.join(',')})`;
            const select = key.join(',');
            let changes: number;
            do {
                ({ changes } = await tx.execute(
                    `DELETE FROM ${table} WHERE ${tuple} IN (SELECT ${select} FROM ${table} WHERE ${predicate} LIMIT ?)`,
                    [siteId, limit], { signal },
                ));
            } while (changes === limit);
        }
    }, { signal });
}

export function insertCrawl(tx: DaemonDatabaseTransaction, values: Record<string, DaemonDatabaseValue>) {
    const columns = Object.keys(values);
    return tx.execute(`INSERT INTO crawls (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, Object.values(values));
}

function insertSeoValuesStatement(target: string, values: readonly unknown[], conflict: string) {
    return `INSERT INTO ${target} VALUES (${values.map(() => '?').join(',')}) ${conflict}`;
}

export function seoRowFitsInsert(target: string, values: readonly (string | number | null)[]) {
    const bytes = values.reduce<number>((total, value) =>
        total + (typeof value === 'string' ? Buffer.byteLength(value) : typeof value === 'number' ? 8 : 1),
    Buffer.byteLength(insertSeoValuesStatement(target, values, '')));
    return bytes <= PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumInputBytes;
}

export async function insertSeoRows(
    tx: DaemonDatabaseTransaction, target: string, rows: Iterable<readonly (string | number | null)[]>,
    signal: AbortSignal, conflict = '',
) {
    const { maximumAffectedRows, maximumInputBytes } = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1;
    const insert = `INSERT INTO ${target}`;
    let rowsInBatch: string[] = [];
    let statement = '';
    let budget = 0;
    let bytes = 2; // JSON array delimiters.
    async function flush() {
        if (!rowsInBatch.length) return;
        await tx.execute(statement, [`[${rowsInBatch.join(',')}]`], { signal });
        rowsInBatch = [];
        bytes = 2;
    }
    for (const row of rows) {
        if (!statement) {
            statement = `${insert} SELECT ${row.map((_, index) => `json_extract(value,'$[${index}]')`).join(',')}
                FROM json_each(?) WHERE true ORDER BY key ${conflict}`;
            budget = maximumInputBytes - Buffer.byteLength(statement);
        }
        const encoded = JSON.stringify(row);
        const rowBytes = Buffer.byteLength(encoded);
        if (rowsInBatch.length === maximumAffectedRows || bytes + rowBytes + Number(rowsInBatch.length > 0) > budget) {
            await flush();
        }
        if (rowBytes + 2 > budget) {
            // JSON escaping can exceed the batch budget when the original bindings still fit.
            await tx.execute(insertSeoValuesStatement(target, row, conflict), row, { signal });
        } else {
            bytes += rowBytes + Number(rowsInBatch.length > 0);
            rowsInBatch.push(encoded);
        }
    }
    await flush();
}

export function jsonRow(alias: string, columns: readonly string[]) {
    return `json_object(${columns.map(column => `'${column}', ${alias}.${column}`).join(', ')})`;
}

export async function readJsonPage<T>(
    db: DaemonDatabaseReadTransaction, select: string, params: readonly DaemonDatabaseValue[],
    order: string, signal: AbortSignal, limit: number = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows,
) {
    const { maximumResultRows, maximumResultBytes } = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1;
    const size = Math.min(limit, maximumResultRows);
    // Measure the encoded SQLite wire rows, including JSON escaping and one separator per row.
    // A single oversized row is passed to the host so its typed size refusal stays visible.
    const rows = await db.query<{ value: string; more: number }>(`
        WITH candidates AS MATERIALIZED (SELECT * FROM (${select}) ORDER BY ${order} LIMIT (? + 1)),
        sized AS (
            SELECT value, row_number() OVER page AS position, count(*) OVER () AS candidate_count,
                sum(length(CAST(json_object('value', value, 'more', 1) AS BLOB)) + 1) OVER page AS bytes
            FROM candidates WINDOW page AS (ORDER BY ${order} ROWS UNBOUNDED PRECEDING)
        ),
        selected AS MATERIALIZED (SELECT * FROM sized WHERE position<=? AND (bytes<=? OR position=1))
        SELECT value, candidate_count>(SELECT count(*) FROM selected) AS more FROM selected ORDER BY position
    `, [...params, size, size, maximumResultBytes], { signal });
    return { items: rows.map(row => JSON.parse(row.value) as T), hasMore: rows[0]?.more === 1 };
}

export async function collectPages<T>(read: (last: T | undefined) => Promise<{ items: T[]; hasMore: boolean }>) {
    const items: T[] = [];
    for (;;) {
        const page = await read(items.at(-1));
        items.push(...page.items);
        if (!page.hasMore) return items;
    }
}

const pageFields = ['url','status_code','fetch_error','redirect_url','title','meta_description','canonical_url','h1',
    'robots_meta','in_sitemap','og_title','og_description','og_image','schema_types','json_ld','canonical_status','ttfb_ms','fetched_at','analysis'];
export const pageJson = (alias: string) => `CASE WHEN ${alias}.url IS NOT NULL THEN ${jsonRow(alias, pageFields)} END`;

const jsonMetrics = "'clicks', clicks, 'impressions', impressions, 'ctr', ctr, 'position', position";

export const DIFF_HEADER_SQL = `
    WITH picked AS (SELECT * FROM crawls WHERE site_id=? AND id=?),
    prior AS (SELECT c.* FROM crawls c JOIN picked p ON c.site_id=p.site_id
        WHERE c.state='succeeded' AND (c.started_at,c.id)<(p.started_at,p.id)
        ORDER BY c.started_at DESC,c.id DESC LIMIT 1)
    SELECT p.state AS currentState, r.id AS previousId, p.truncated, r.truncated AS previousTruncated,
        p.sitemap_status AS currentSitemap, r.sitemap_status AS previousSitemap, p.discovery AS currentDiscovery,
        (SELECT count(*) FROM crawl_pages WHERE crawl_id=p.id)<p.pages_total AS currentPruned,
        (SELECT count(*) FROM crawl_pages WHERE crawl_id=r.id)<r.pages_total AS previousPruned
    FROM picked p LEFT JOIN prior r ON 1
`;
export const DIFF_PAGE_SQL = `
    SELECT c.url, json_object('url', c.url, 'current', json(${pageJson('c')}), 'previous', json(${pageJson('r')})) AS value
    FROM crawl_pages c LEFT JOIN crawl_pages r ON r.crawl_id=? AND r.url=c.url
    WHERE c.crawl_id=? AND c.url>?
    UNION ALL
    SELECT r.url, json_object('url', r.url, 'current', NULL, 'previous', json(${pageJson('r')})) AS value
    FROM crawl_pages r LEFT JOIN crawl_pages c ON c.crawl_id=? AND c.url=r.url
    WHERE r.crawl_id=? AND r.url>? AND c.url IS NULL
`;
export const GSC_DIMENSION_SQL = `
    SELECT key, json_object('key', key, ${jsonMetrics}, 'windowStart', window_start,
        'windowEnd', window_end, 'incomplete', json(CASE WHEN incomplete=1 THEN 'true' ELSE 'false' END)) AS value
    FROM search_dimensions WHERE site_id=?1 AND source='gsc' AND property=?2 AND dimension=?3 AND (?6 IS NULL OR key>?6)
    AND (?4 IS NULL OR window_start=?4)
    AND window_end=COALESCE(?5, (SELECT max(window_end) FROM search_dimensions
        WHERE site_id=?1 AND source='gsc' AND property=?2 AND dimension=?3))
`;
export const GSC_DAILY_SQL = `
    SELECT date, json_object('date', date, ${jsonMetrics}) AS value FROM search_daily WHERE site_id=? AND source='gsc' AND property=?
    AND (? IS NULL OR date<?)
`;
export const GSC_UNOBSERVED_SQL = `
    WITH current_window AS (
        SELECT ?3 AS start, COALESCE(?4, (SELECT max(window_end) FROM search_dimensions
            WHERE site_id=?1 AND property=?2 AND source='gsc' AND dimension='page')) AS end
    )
    SELECT p.url, json_object('url', p.url, 'robotsMeta', p.robots_meta, 'impressions', k.impressions) AS value
    FROM current_window w CROSS JOIN crawl_pages p
    LEFT JOIN search_dimensions k ON k.site_id=?1 AND k.property=?2 AND k.source='gsc' AND k.dimension='page'
        AND k.key=p.url AND k.window_end=w.end AND (w.start IS NULL OR k.window_start=w.start)
    WHERE p.crawl_id=(SELECT id FROM crawls WHERE site_id=?1 AND state='succeeded' ORDER BY started_at DESC, id DESC LIMIT 1)
    AND EXISTS (SELECT 1 FROM search_dimensions WHERE site_id=?1 AND property=?2 AND source='gsc' AND dimension='page'
        AND window_end=w.end AND (w.start IS NULL OR window_start=w.start))
    AND p.url>?5 AND p.status_code BETWEEN 200 AND 299
    AND (p.canonical_url IS NULL OR p.canonical_url=p.url) AND COALESCE(k.impressions,0)=0
`;
export const GSC_DEPLOYS_SQL = `
    SELECT c.started_at, c.id, json_object('crawlId', c.id, 'deploymentId', c.deployment_id,
        'startedAt', c.started_at, 'deploymentObservedAt', c.deployment_observed_at, 'commitSha', c.commit_sha, 'finishedAt', c.finished_at) AS value
    FROM crawls c WHERE c.site_id=? AND c.deployment_id IS NOT NULL AND (? IS NULL OR (c.started_at,c.id)>(?,?))
`;
export const GSC_LATEST_FINAL_SQL = "SELECT max(date) AS latest FROM search_daily WHERE site_id=? AND property=? AND source='gsc'";
