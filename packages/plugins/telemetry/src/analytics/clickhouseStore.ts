import { metricPeriodAlignment } from '@happier-dev/plugin-sdk/database';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1, type AnalyticsBreakdownDimensionV1, type AnalyticsFunnelStepV1 } from '@happier-dev/database-protocol';
import { deploymentVersionVisitorAnalyticsFilterV1 } from '@happier-dev/plugin-sdk/database';
import { ANALYTICS_CAMPAIGN_KEYS, ANALYTICS_DIRECT_SOURCE_KEY, ANALYTICS_PUBLICATION_CAMPAIGN_KEY } from '@happier-dev/analytics/attribution';
import type { AnalyticsEventV1, AnalyticsStore, AnalyticsWindow } from './types.js';
import { liveActivePageLimit, projectAnalyticsExport, type AnalyticsExportEvent } from './types.js';
import { projectRetention, retentionQuery, type RetentionRow } from './retention.js';
import { discoveredReferralPostLimit, pageview, projectReferralAttribution, projectReferralChannels, referralAttributionSql, referralChannelSql, resolveReferralPostWindows,
    type ReferralAttributionRow, type ReferralChannelRow } from './attribution.js';
import { projectVersionComparison, evidenceThrough, withRetentionGap, type ScopedVersionComparisonQuery } from './versionComparison.js';
import { goalRateCohort } from './goalRate.js';
import { comparisonArrivals, comparisonQuery, withComparisonArrivals, versionBreakdownQuery, versionCohortDayMs, versionEvidenceExpired, versionWayQuery,
    versionContextScope, type VersionBreakdownDimension } from './versionComparisonQuery.js';
import { botTrafficDayMs, botTrafficPageSize, botVisitEvent, productEventPredicate, projectBotTrafficPage, type BotTrafficRow } from './botTraffic.js';
import { projectWebVitalsPage, selectWebVitalSamples, webVitalEvent, webVitalMetricSql, webVitalPageSize, type WebVitalsRow } from './webVitals.js';
import { projectVisits, visitMetricsSql, visitPageviewWindow, type AnalyticsVisitMetrics } from './visits.js';
import { catalogArrivalDays, catalogArrivalPage, missingEventName } from './catalogArrivalHistory.js';
import type { AnalyticsCatalogNames, AnalyticsCatalogNamesInput, AnalyticsPageEventObservation } from './types.js';

const minute = 60_000;
const liveMinutes = 30;

function liveWindow(until: number) {
    const end = Math.ceil(until / minute) * minute;
    return { since: Math.max(0, end - liveMinutes * minute), end };
}
// Match the official ClickHouse HTTP client's default request timeout.
const requestTimeoutMs = 30_000;

function requestDeadline() {
    return AbortSignal.timeout(requestTimeoutMs);
}
const millisecond = 'toUnixTimestamp64Milli(at)';

function bucketExpression(timestamp: string, bucketMs: number) {
    const { epoch } = metricPeriodAlignment(bucketMs);
    return `intDiv(${timestamp} - (${epoch}), {bucketMs:Int64}) * {bucketMs:Int64} + (${epoch})`;
}

const referrerHostname = `lower(trim(TRAILING '.' FROM domain(if(position(referrer, '://') > 0,
    referrer, concat('https://', referrer)))))`;
const eventColumns = {
    partition: 'LowCardinality(String)',
    id: 'String',
    at: "DateTime64(3, 'UTC')",
    name: 'LowCardinality(String)',
    path: 'Nullable(String)',
    referrer: 'Nullable(String)',
    actor_id: 'String',
    version_context: 'String',
    service_name: 'LowCardinality(Nullable(String))',
    service_version: 'LowCardinality(Nullable(String))',
    utm_source: 'LowCardinality(Nullable(String))',
    utm_medium: 'LowCardinality(Nullable(String))',
    utm_campaign: 'LowCardinality(Nullable(String))',
    device: 'LowCardinality(Nullable(String))',
    browser: 'LowCardinality(Nullable(String))',
    os: 'LowCardinality(Nullable(String))',
    properties: 'Map(String, String)',
    position: 'UInt64',
} as const;
const createTable = `CREATE TABLE IF NOT EXISTS analytics_events (
    ${Object.entries(eventColumns).map(([name, type]) => `${name} ${type}`).join(',\n    ')},
    inserted_at DateTime64(9, 'UTC'),
    version UInt64
) ENGINE = ReplacingMergeTree(version)
PARTITION BY toYYYYMM(at)
ORDER BY (partition, id)`;

const columnByDimension = {
    event: 'name', path: 'path', referrer: 'referrer', utm_source: 'utm_source', utm_medium: 'utm_medium',
    utm_campaign: 'utm_campaign', device: 'device', browser: 'browser', os: 'os', release: 'service_version', service: 'service_name',
} as const satisfies Record<Exclude<AnalyticsBreakdownDimensionV1['kind'], 'entry' | 'exit' | 'property'>, keyof typeof eventColumns>;
const counts = "count() AS events, uniqExact(nullIf(actor_id, '')) AS actors";

type BindingValue = string | number | readonly string[] | readonly number[];
type Bindings = Record<string, BindingValue>;
function escapeParameter(value: string) {
    // The HTTP parameter parser uses ClickHouse's escaped format after percent decoding.
    return value.replaceAll('\\', '\\\\').replaceAll('\t', '\\t').replaceAll('\n', '\\n')
        .replaceAll('\r', '\\r').replaceAll('\0', '\\0');
}

function encodeParameter(value: BindingValue): string {
    if (typeof value === 'string') return escapeParameter(value);
    if (typeof value === 'number') return String(value);
    // ClickHouse HTTP Array(T) parameters use single-quoted escaped items for strings and unquoted literals for numbers.
    return `[${value.map(item => typeof item === 'string'
        ? `'${escapeParameter(item).replaceAll("'", "\\'")}'`
        : String(item)).join(',')}]`;
}

const eventIdLookupParameter = {
    // ClickHouse 24.8 applies its default http_max_field_value_size before URL decoding.
    maxBytes: 128 * 1024,
    // Counting the name and brackets for each submission gives an upper bound for the combined value.
    measureBytes: (ids: readonly string[]) => new URLSearchParams({ param_ids: encodeParameter(ids) }).toString().length,
};

function* lookupIdSlices(ids: Iterable<string>): Generator<string[]> {
    let slice: string[] = [];
    let bytes = 0;
    for (const id of ids) {
        const size = eventIdLookupParameter.measureBytes([id]);
        if (slice.length && bytes + size > eventIdLookupParameter.maxBytes) {
            yield slice;
            slice = [];
            bytes = 0;
        }
        slice.push(id);
        bytes += size;
    }
    if (slice.length) yield slice;
}

function storedProperty(key: string) {
    return `properties[{${key}:String}]`;
}

function matchesStep({ propertyFilter }: AnalyticsFunnelStepV1, index: number, eventName: string, params: Bindings) {
    const name = `name = ${eventName}`;
    if (!propertyFilter) return name;
    if (propertyFilter.key === 'path' && typeof propertyFilter.value === 'string') {
        params[`step${index}_path`] = propertyFilter.value;
        params[`step${index}_key`] = propertyFilter.key;
        params[`step${index}_value`] = JSON.stringify(propertyFilter.value);
        return `${name} AND (path = {step${index}_path:String} OR ${storedProperty(`step${index}_key`)} = {step${index}_value:String})`;
    }
    params[`step${index}_key`] = propertyFilter.key;
    params[`step${index}_value`] = JSON.stringify(propertyFilter.value);
    return `${name} AND ${storedProperty(`step${index}_key`)} = {step${index}_value:String}`;
}

function versionDialect(input: ScopedVersionComparisonQuery, dimension?: VersionBreakdownDimension) {
    const through = evidenceThrough(input);
    const field = dimension === 'entry' || dimension === 'next' ? undefined : dimension ?? ('visitorGroup' in input && input.visitorGroup ? 'device' : undefined);
    const { where, params } = selection({ partition: input.partition, since: input.enrollmentStartsAt, until: through });
    let bindings = 0;
    const bind = (value: string | number) => {
        const name = `comparison${bindings++}`;
        params[name] = value;
        return `{${name}:${typeof value === 'string' ? 'String' : 'Int64'}}`;
    };
    const dialect = {
        arrivalScope: `SELECT name, path, properties, version_context != '' AS hasVersion
            FROM analytics_events FINAL WHERE ${where}`,
        scope: `SELECT name, path, properties, id AS eventId, ${millisecond} AS sampleAt,
            ${field ? `${field},` : ''}
            JSONExtractString(ctx, 'visitorId') AS visitorId, JSONExtractString(ctx, 'version') AS contextVersion,
            JSONExtractString(ctx, 'outcome') AS outcome
            FROM (SELECT * FROM analytics_events FINAL WHERE ${where} AND version_context != '')
            ARRAY JOIN JSONExtractArrayRaw(version_context) AS ctx
            WHERE ${versionContextScope(input, bind, (name, type) => `JSONExtract${type === 'text' ? 'String' : 'Int'}(ctx, '${name}')`)}`,
        bind,
        firstValue: (field: string, window: string) => `tupleElement(FIRST_VALUE(tuple(${field})) OVER (${window}), 1)`,
        day: (timestamp: string) => `intDiv(${timestamp}, ${versionCohortDayMs}) * ${versionCohortDayMs}`,
        matches: (step: AnalyticsFunnelStepV1, index: number) => matchesStep(step, index, bind(step.event), params),
        numericProperty: (key: string) => `toFloat64OrNull(properties[${bind(key)}])`,
    };
    return { dialect, params };
}

function selection(input: AnalyticsWindow & { event?: string }, audience: 'product' | 'bot' = 'product') {
    const params: Bindings = { partition: input.partition, since: input.since, until: input.until };
    const clauses = ['partition = {partition:String}', 'at >= fromUnixTimestamp64Milli({since:Int64})',
        'at < fromUnixTimestamp64Milli({until:Int64})'];
    if (audience === 'product') clauses.push(productEventPredicate);
    const event = audience === 'bot' ? botVisitEvent : input.event;
    if (input.serviceName !== undefined) {
        params.service = input.serviceName;
        clauses.push('service_name = {service:String}');
    }
    if (event !== undefined) {
        params.event = event;
        clauses.push('name = {event:String}');
    }
    const versionFilters = input.filters?.filter(filter => filter.kind === 'version') ?? [];
    for (const [index, filter] of (input.filters ?? []).entries()) {
        const name = `filter${index}`;
        if (filter.kind === 'version') continue;
        if (filter.kind === 'test') {
            params[name] = filter.value;
            const versions = versionFilters.map((version, versionIndex) => {
                const key = `${name}_version${versionIndex}`;
                params[key] = version.value;
                return `AND JSONExtractString(ctx, 'version') ${version.operator === 'is' ? '=' : '!='} {${key}:String}`;
            });
            const match = `arrayExists(ctx -> JSONExtractString(ctx, 'kind') = 'test'
                AND JSONExtractString(ctx, 'testId') = {${name}:String} ${versions.join(' ')}, JSONExtractArrayRaw(version_context))`;
            clauses.push(filter.operator === 'is' ? match : `NOT ${match}`);
        } else if (filter.kind === 'property') {
            params[`${name}_key`] = filter.key;
            params[`${name}_value`] = JSON.stringify(filter.value);
            // Map lookup yields the empty string for a missing key. Every scalar encodes to nonempty JSON.
            const operator = filter.operator === 'is' ? '=' : '!=';
            clauses.push(`${storedProperty(`${name}_key`)} ${operator} {${name}_value:String}`);
        } else {
            params[name] = filter.value;
            const match = `ifNull(${columnByDimension[filter.kind]} = {${name}:String}, false)`;
            clauses.push(filter.operator === 'is' ? match : `NOT ${match}`);
        }
    }
    return { where: clauses.join(' AND '), params };
}

function eventRow(partition: string, event: AnalyticsEventV1, position: number) {
    return {
        partition, id: event.id, at: event.at, name: event.name, path: event.path ?? null,
        referrer: event.referrer ?? null, actor_id: event.actorId ?? '',
        version_context: event.versionContext?.length ? JSON.stringify(event.versionContext) : '',
        service_name: event.serviceName ?? null, service_version: event.serviceVersion ?? null,
        utm_source: event.utm_source ?? null, utm_medium: event.utm_medium ?? null, utm_campaign: event.utm_campaign ?? null,
        device: event.device ?? null, browser: event.browser ?? null, os: event.os ?? null, position,
        properties: Object.fromEntries(Object.entries(event.properties ?? {}).map(([key, value]) => [key, JSON.stringify(value)])),
    };
}

type Counts = { events: number; actors: number };
type Bucket = { at: number; events: number; uniqueActors: number | null };
type CatalogWindow = AnalyticsWindow & { limit: number; offset?: number };
type CatalogProperties = { propertyKeys: string[]; hasMore: boolean };

type InsertObservation = Readonly<{ queryId: string; writeBefore?: number; failure?: unknown }>;

type ActorErasurePreparation = (findStoredEvents: (ids: readonly string[]) => Promise<ReadonlySet<string>>) => Promise<void>;

const erasureScope = 'partition = {partition:String} AND inserted_at < fromUnixTimestamp64Nano({beforeNs:Int64})';
const erasureActor = `${erasureScope} AND actor_id = {actorId:String}`;
const versionVisitorIdentity = (ctx: string) => `toJSONString((JSONExtractString(${ctx}, 'kind'),
    if(JSONExtractString(${ctx}, 'kind') = 'test', JSONExtractString(${ctx}, 'testId'), JSONExtractString(${ctx}, 'key')),
    JSONExtractString(${ctx}, 'visitorId')))`;
const actorVisitorLinks = `
    SELECT DISTINCT ${versionVisitorIdentity('ctx')} AS identity
    FROM (SELECT version_context FROM analytics_events FINAL WHERE ${erasureActor} AND version_context != '')
    ARRAY JOIN JSONExtractArrayRaw(version_context) AS ctx
    WHERE JSONExtractString(ctx, 'visitorId') != ''`;
const linkedAnonymous = (identities: string) =>
    `arrayExists(ctx -> JSONExtractString(ctx, 'visitorId') != ''
        AND (actor_id = '' OR JSONExtractBool(ctx, 'anonymous'))
        AND ${versionVisitorIdentity('ctx')} IN ${identities}, JSONExtractArrayRaw(version_context))`;

function httpError(status?: number, clickhouseCode?: string | null) {
    if (status === undefined || status >= 500) {
        return Object.assign(new Error('ClickHouse analytics store is unavailable'), {
            code: 'analytics_store_unavailable' as const, status, clickhouseCode,
        });
    }
    return Object.assign(new Error(`ClickHouse analytics request failed (HTTP ${status})`), { status, clickhouseCode });
}

function createSerializer() {
    let pending = Promise.resolve();
    return <T>(operation: () => Promise<T>) => {
        const result = pending.then(operation);
        pending = result.then(() => undefined, () => undefined);
        return result;
    };
}

// One page asks for many reads at once, and saved Views read beside it. Together they need several times the memory of
// the largest one, and the store then refuses them all or is ended by the system. So all reads of one store wait in one line.
const readLines = new Map<string, ReturnType<typeof createSerializer>>();
function readLine(url: string) {
    const line = readLines.get(url) ?? createSerializer();
    readLines.set(url, line);
    return line;
}

export function createClickHouseAnalyticsStore(options: {
    url: string | URL;
    retentionDays?: number;
    /** Coverage for a reader that does not own warehouse TTL setup. */
    readRetentionDays?: number;
    ingestTimeoutMs?: number;
    publish?: (partition: string) => void;
    fetch?: typeof globalThis.fetch;
}): Omit<AnalyticsStore, 'ingest' | 'deleteActor'> & {
    queryLivePartitionCounts(partitions: readonly string[], until: number, signal?: AbortSignal): Promise<
        readonly { partition: string; events: number; pageviews: number }[]>;
    eventIdLookupParameter: Readonly<{ maxBytes: number; measureBytes(ids: readonly string[]): number }>;
    existingEventIds(partition: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
    deleteActor(partition: string, actorId: string, prepare?: ActorErasurePreparation): Promise<{ deleted: number }>;
    ingest(partition: string, events: readonly AnalyticsEventV1[], queryId?: string, writeBefore?: number): Promise<{ accepted: number }>;
    quiescentInsertIds(inserts: readonly InsertObservation[], onLookupFailure: () => void): Promise<ReadonlySet<string>>;
    hasQuiescentInserts(inserts: readonly InsertObservation[], signal?: AbortSignal): Promise<boolean>;
    startReadDeadline(): AbortSignal;
} {
    const transport = options.fetch ?? globalThis.fetch;

    function connection() {
        const endpoint = new URL(options.url);
        const headers: Record<string, string> = {};
        if (endpoint.username || endpoint.password) {
            headers['X-ClickHouse-User'] = decodeURIComponent(endpoint.username);
            headers['X-ClickHouse-Key'] = decodeURIComponent(endpoint.password);
            endpoint.username = '';
            endpoint.password = '';
        }
        endpoint.searchParams.set('wait_end_of_query', '1');
        endpoint.searchParams.set('output_format_json_quote_64bit_integers', '0');
        endpoint.searchParams.set('do_not_merge_across_partitions_select_final', '0');
        return { endpoint, headers };
    }
    let connected: ReturnType<typeof connection> | undefined;
    async function send(sql: string, params: Bindings = {}, incoming?: FormData, signal?: AbortSignal, queryId?: string,
        settings: Readonly<Record<string, string>> = {}) {
        try { connected ??= connection(); }
        catch { throw httpError(); }
        const { endpoint, headers } = connected;
        const url = new URL(endpoint);
        for (const [name, value] of Object.entries(settings)) url.searchParams.set(name, value);
        for (const [name, value] of Object.entries(params)) {
            url.searchParams.set(`param_${name}`, encodeParameter(value));
        }
        if (incoming) {
            if (queryId) url.searchParams.set('query_id', queryId);
            url.searchParams.set('query', sql);
            url.searchParams.set('incoming_format', 'JSONEachRow');
            url.searchParams.set('incoming_structure', Object.entries(eventColumns)
                .map(([name, type]) => `${name} ${name === 'at' ? 'Int64' : type}`).join(', '));
            if (options.ingestTimeoutMs !== undefined) {
                url.searchParams.set('max_execution_time', String(Math.ceil(options.ingestTimeoutMs / 1000)));
            }
        }
        let response: Response;
        let body: string;
        try {
            response = await transport(url, {
                method: 'POST', headers, body: incoming ?? sql, redirect: 'error',
                signal: signal ?? requestDeadline(),
            });
            body = await response.text();
        } catch {
            throw httpError();
        }
        const code = response.headers.get('X-ClickHouse-Exception-Code');
        if (!response.ok || code) {
            const error = httpError(response.status, code);
            if (queryId && code && response.headers.get('X-ClickHouse-Query-Id') === queryId) {
                // A complete, matching ClickHouse exception ends this synchronous insert. Earlier blocks may have landed.
                throw Object.assign(error, { finishedInsertQueryId: queryId });
            }
            throw error;
        }
        return { body, headers: response.headers };
    }

    // ClickHouse finishes a read that nobody waits for any more, beside the next one, unless it is asked to stop.
    // It listens for that only in reads that are marked as such.
    const readSettings = { readonly: '2', cancel_http_readonly_queries_on_client_close: '1' };
    async function lookup<Row>(sql: string, params: Bindings, signal?: AbortSignal) {
        const { body } = await request(`${sql} FORMAT JSONEachRow`, params, undefined, signal, undefined, readSettings);
        return body.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Row);
    }
    const serializeRead = readLine(String(options.url));
    function query<Row>(sql: string, params: Bindings, signal?: AbortSignal, timeoutMs?: number) {
        return serializeRead(() => {
            if (signal?.aborted) throw httpError();
            const readSignal = signal && timeoutMs !== undefined
                ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
                : signal;
            return lookup<Row>(sql, params, readSignal);
        });
    }

    let ready: Promise<unknown> | undefined;
    function retainedSince(readAt: number, days = options.retentionDays) {
        // TTL expires at second precision and includes the cutoff second.
        return days === undefined ? undefined
            : Math.floor(readAt / 1000) * 1000 - days * versionCohortDayMs + 1000;
    }

    async function initialize(signal?: AbortSignal) {
        const days = options.retentionDays;
        if (days !== undefined && (!Number.isSafeInteger(days) || days < 1)) {
            throw new RangeError('Analytics retention requires positive whole days');
        }
        await send(createTable, {}, undefined, signal);
        await send("ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS version_context String", {}, undefined, signal);
        if (days !== undefined) {
            // Let background merges expire existing parts without an immediate full-table mutation.
            await send(`ALTER TABLE analytics_events MODIFY TTL toDateTime(at) + INTERVAL ${days} DAY
                SETTINGS materialize_ttl_after_modify = 0`, {}, undefined, signal);
        }
    }

    async function request(sql: string, params: Bindings = {}, incoming?: FormData, signal?: AbortSignal, queryId?: string,
        settings?: Readonly<Record<string, string>>) {
        await (ready ??= initialize(signal).catch(error => { ready = undefined; throw error; }));
        return send(sql, params, incoming, signal, queryId, settings);
    }

    const serializeClear = createSerializer();

    function retentionCoverage(since: number): { retainedSince?: number } {
        const cutoff = retainedSince(Date.now(), options.retentionDays ?? options.readRetentionDays);
        return cutoff !== undefined && since < cutoff ? { retainedSince: cutoff } : {};
    }

    const trend: AnalyticsStore['queryTrend'] = async input => {
        const coverage = retentionCoverage(input.since);
        const { where, params } = selection(input);
        const rows = await query<Counts & { bucket: number; isTotal: number }>(`
            SELECT ${bucketExpression(millisecond, input.bucketMs)} AS bucket,
                grouping(bucket) AS isTotal, ${counts}
            FROM analytics_events FINAL WHERE ${where}
            GROUP BY GROUPING SETS ((bucket), ()) ORDER BY bucket`, { ...params, bucketMs: input.bucketMs }, input.signal);
        const total = rows.find(row => row.isTotal);
        return { totalEvents: total?.events ?? 0, uniqueActors: total?.actors || null, ...coverage,
            buckets: rows.filter(row => !row.isTotal)
                .map(row => ({ at: row.bucket, events: row.events, uniqueActors: row.actors || null })) };
    };

    const breakdown: AnalyticsStore['queryBreakdown'] = async input => {
        const { where, params } = selection(input);
        const dimension = input.dimension;
        const typedProperty = dimension.kind === 'property' && dimension.scalarValues === true;
        let source: string;
        if (dimension.kind === 'entry' || dimension.kind === 'exit') {
            const endpointPath = dimension.kind === 'entry' ? 'argMin' : 'argMax';
            source = `SELECT ${endpointPath}(path, (at, inserted_at, position)) AS key, actor_id
                FROM analytics_events FINAL WHERE ${where} AND name = '${pageview}' AND path IS NOT NULL AND actor_id != ''
                GROUP BY actor_id`;
        } else if (dimension.kind === 'property') {
            params.dimensionKey = dimension.key;
            const raw = storedProperty('dimensionKey');
            // Preserve the JSON scalar for filter choices. The display dimension keeps SQLite's existing 0/1 convention.
            const key = typedProperty ? 'value' : `multiIf(startsWith(value, '"'), JSONExtractString(value),
                value = 'true', '1', value = 'false', '0', value)`;
            source = `WITH ${raw} AS value SELECT ${key} AS key, actor_id
                FROM analytics_events FINAL WHERE ${where} AND value != ''`;
        } else if (dimension.kind === 'referrer') {
            const campaignKeys = ANALYTICS_CAMPAIGN_KEYS.map(key => `'${key}'`).join(', ');
            const directPageview = `isNull(referrer) AND isNull(utm_source) AND isNull(utm_medium) AND isNull(utm_campaign)
                AND NOT hasAny(mapKeys(properties), [${campaignKeys}])`;
            source = `WITH
                scoped AS (SELECT * FROM analytics_events FINAL WHERE ${where}),
                direct_actors AS (
                    SELECT actor_id FROM scoped
                    WHERE name = '${pageview}' AND actor_id != ''
                    GROUP BY actor_id
                    HAVING countIf(${directPageview}) = count()
                ),
                referrer_sources AS (
                    SELECT referrer AS key, actor_id FROM scoped
                    UNION ALL
                    SELECT '${ANALYTICS_DIRECT_SOURCE_KEY}' AS key, actor_id FROM scoped
                    WHERE name = '${pageview}' AND actor_id != ''
                        AND actor_id IN (SELECT actor_id FROM direct_actors)
                )
                SELECT key, actor_id FROM referrer_sources`;
        } else {
            source = `SELECT ${columnByDimension[dimension.kind]} AS key, actor_id FROM analytics_events FINAL WHERE ${where}`;
        }
        const rows = await query<Counts & { key: string }>(`
            SELECT key, ${counts} FROM (${source}) WHERE key IS NOT NULL
            GROUP BY key ORDER BY events DESC, key
            LIMIT {limit:UInt64} OFFSET {offset:UInt64}`,
        { ...params, limit: input.limit + 1, offset: input.offset ?? 0 }, input.signal);
        return { rows: rows.slice(0, input.limit).map(({ key, events, actors }) => ({
            key, events, uniqueActors: actors || null,
            ...(typedProperty ? { propertyValue: TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.propertyValue.parse(JSON.parse(key)) } : {}),
        })), hasMore: rows.length > input.limit };
    };

    async function listCatalog(input: AnalyticsCatalogNamesInput): Promise<AnalyticsCatalogNames>;
    async function listCatalog(input: CatalogWindow & { kind: 'properties'; event?: string }): Promise<CatalogProperties>;
    async function listCatalog(input: AnalyticsCatalogNamesInput | (CatalogWindow & { kind: 'properties'; event?: string })) {
        const observations = input.kind === 'names' && input.pageEventObservations;
        const { where, params } = selection(observations ? { ...input, event: missingEventName } : input);
        const paging = { ...params, limit: input.limit + 1, offset: input.offset ?? 0 };
        if (observations) {
            const rows = await query<AnalyticsPageEventObservation>(`
                SELECT JSONExtractString(properties['ruleId']) AS ruleId, max(${millisecond}) AS sinceMs
                FROM analytics_events FINAL WHERE ${where} AND startsWith(properties['ruleId'], '"') AND ruleId != ''
                GROUP BY ruleId ORDER BY ruleId LIMIT {limit:UInt64} OFFSET {offset:UInt64}`, paging, input.signal);
            return { events: [], pageEventObservations: rows.slice(0, input.limit), hasMore: rows.length > input.limit };
        }
        if (input.kind === 'names') {
            const days = input.arrivalHistory ? catalogArrivalDays(input.until) : [];
            const history = input.arrivalHistory ? `, max(${millisecond}) AS lastArrivedAtMs, [${days.map((_, index) =>
                `countIf(${millisecond} >= {start${index}:Int64} AND ${millisecond} < {end${index}:Int64})`).join(', ')}] AS days` : '';
            for (const [index, day] of days.entries()) {
                Object.assign(paging, { [`start${index}`]: day.start, [`end${index}`]: day.end });
            }
            const rows = await query<AnalyticsCatalogNames['events'][number]>(`
                SELECT name, count() AS count${history} FROM analytics_events FINAL WHERE ${where}
                GROUP BY name ORDER BY count DESC, name LIMIT {limit:UInt64} OFFSET {offset:UInt64}`, paging, input.signal);
            return catalogArrivalPage(input, rows.slice(0, input.limit), rows.length > input.limit);
        }
        const rows = await query<{ key: string }>(`
            SELECT DISTINCT arrayJoin(arrayFilter(name -> name != '', mapKeys(properties))) AS key FROM analytics_events FINAL WHERE ${where}
            ORDER BY key LIMIT {limit:UInt64} OFFSET {offset:UInt64}`, paging, input.signal);
        return { propertyKeys: rows.slice(0, input.limit).map(row => row.key), hasMore: rows.length > input.limit };
    }

    async function lastSampleAt(partition: string, includeBots = false) {
        const [row] = await query<{ at: number }>(`
            SELECT toUnixTimestamp64Milli(analytics_events.at) AS at FROM analytics_events FINAL
            WHERE partition = {partition:String} ${includeBots ? '' : `AND ${productEventPredicate}`}
            ORDER BY analytics_events.at DESC LIMIT 1`, { partition });
        return row?.at ?? null;
    }

    async function ingest(partition: string, events: readonly AnalyticsEventV1[], queryId?: string, writeBefore?: number) {
        if (!events.length) return { accepted: 0 };
        const seen = new Set<string>();
        const rows = events.flatMap((event, position) => {
            if (seen.has(event.id)) return [];
            seen.add(event.id);
            return [JSON.stringify(eventRow(partition, event, position))];
        });
        const incoming = new FormData();
        incoming.set('incoming', new Blob([rows.join('\n')]), 'events.jsonl');
        const columns = Object.keys(eventColumns);
        const values = columns.map(column => column === 'at' ? "fromUnixTimestamp64Milli(at, 'UTC')" : column);
        // ReplacingMergeTree(version) keeps the highest version per (partition, id).
        // Subtracting now64(9) nanos from Int64 max makes deduplication first-write-wins across replicas.
        const { headers } = await request(`
            INSERT INTO analytics_events (${columns.join(', ')}, inserted_at, version)
            SELECT ${values.join(', ')}, now64(9), toUInt64(9223372036854775807 - toUnixTimestamp64Nano(now64(9)))
            FROM incoming ${writeBefore === undefined ? '' : 'WHERE throwIf(toUnixTimestamp(nowInBlock()) >= {writeBefore:UInt32}) = 0'}
            SETTINGS async_insert = 0`.trim(), writeBefore === undefined ? { partition } : { partition, writeBefore }, incoming,
            options.ingestTimeoutMs === undefined ? undefined : AbortSignal.timeout(options.ingestTimeoutMs), queryId);
        const accepted = Number(JSON.parse(headers.get('X-ClickHouse-Summary') ?? '{}').written_rows);
        if (!Number.isSafeInteger(accepted) || accepted < 0 || accepted > rows.length) {
            throw new Error('ClickHouse did not report the number of inserted analytics events');
        }
        if (accepted) options.publish?.(partition);
        return { accepted };
    }

    async function pendingInserts(
        inserts: readonly InsertObservation[], signal?: AbortSignal, onLookupFailure?: () => void,
    ) {
        async function observe<Row>(sql: string, queryIds: string[]): Promise<Row[]> {
            try {
                return await lookup<Row>(sql, { queryIds }, signal);
            } catch (error) {
                if (!onLookupFailure) throw error;
                // This slice yields no proof. Other successful lookups still settle their inserts.
                onLookupFailure();
                return [];
            }
        }

        const pending = new Map(inserts.filter(({ queryId, failure }) =>
            !(failure instanceof Error && 'finishedInsertQueryId' in failure && failure.finishedInsertQueryId === queryId),
        ).map(insert => [insert.queryId, insert.writeBefore]));
        const boundedIds = [...pending].filter(([, writeBefore]) => writeBefore !== undefined).map(([queryId]) => queryId);
        for (const queryIds of lookupIdSlices(boundedIds)) {
            // This sample is on the same single-node store as the insert. An expired query can
            // still own a block admitted earlier, so require both expiry and absence from the process list.
            const [sample] = await observe<{ observedAt: number; runningIds: string[] }>(
                `SELECT toUnixTimestamp(now()) AS observedAt, groupArray(query_id) AS runningIds
                FROM system.processes WHERE query_id IN {queryIds:Array(String)}`,
                queryIds);
            if (sample && Number.isSafeInteger(sample.observedAt) && Array.isArray(sample.runningIds)
                && sample.runningIds.every(id => typeof id === 'string')) {
                const running = new Set(sample.runningIds);
                for (const queryId of queryIds) {
                    const writeBefore = pending.get(queryId);
                    if (writeBefore !== undefined && sample.observedAt >= writeBefore && !running.has(queryId)) {
                        pending.delete(queryId);
                    }
                }
            }
        }
        for (const queryIds of lookupIdSlices(pending.keys())) {
            const rows = await observe<{ query_id: string }>(
                `SELECT DISTINCT query_id FROM system.query_log
                WHERE query_id IN {queryIds:Array(String)} AND is_initial_query = 1
                AND type IN ('QueryFinish', 'ExceptionBeforeStart', 'ExceptionWhileProcessing')`,
                queryIds);
            for (const row of rows) pending.delete(row.query_id);
        }
        return pending;
    }

    async function lookupEventIds(where: string, params: Bindings, ids: readonly string[]): Promise<ReadonlySet<string>> {
        const stored = new Set<string>();
        for (const slice of lookupIdSlices(ids)) {
            const rows = await lookup<{ id: string }>(
                `SELECT DISTINCT id FROM analytics_events WHERE id IN {ids:Array(String)} AND (${where})`,
                { ...params, ids: slice },
            );
            for (const { id } of rows) stored.add(id);
        }
        return stored;
    }

    return {
        eventIdLookupParameter,
        existingEventIds: (partition, ids) => lookupEventIds('partition = {partition:String}', { partition }, ids),
        ingest,
        async quiescentInsertIds(inserts, onLookupFailure) {
            const pending = await pendingInserts(inserts, undefined, onLookupFailure);
            return new Set(inserts.map(({ queryId }) => queryId).filter(queryId => !pending.has(queryId)));
        },
        async hasQuiescentInserts(inserts, signal) {
            return (await pendingInserts(inserts, signal)).size === 0;
        },
        startReadDeadline: requestDeadline,
        queryTrend: trend,
        async queryBotTraffic(input) {
            const { where, params } = selection(input, 'bot');
            const limit = input.limit ?? botTrafficPageSize;
            const rows = await query<BotTrafficRow>(`
                SELECT bucket AS at, family, purpose, count() AS count
                FROM (
                    SELECT ${bucketExpression(millisecond, botTrafficDayMs)} AS bucket,
                        JSONExtract(properties['family'], 'String') AS family,
                        JSONExtract(properties['purpose'], 'String') AS purpose
                    FROM analytics_events FINAL WHERE ${where}
                )
                GROUP BY bucket, family, purpose
                ORDER BY bucket, family, purpose LIMIT {limit:UInt64} OFFSET {offset:UInt64}`,
            { ...params, bucketMs: botTrafficDayMs, limit: limit + 1, offset: input.offset ?? 0 }, input.signal);
            return projectBotTrafficPage(rows, limit);
        },
        async queryWebVitals(input) {
            const { where, params } = selection(selectWebVitalSamples(input));
            const limit = input.limit ?? webVitalPageSize;
            const wholeWindow = input.groupBy === 'window';
            const bucket = wholeWindow ? '{since:Int64}' : bucketExpression(millisecond, input.bucketMs);
            const absent = 'CAST(NULL AS Nullable(String))';
            const deployment = input.groupBy !== undefined ? absent
                : "nullIf(JSONExtract(properties['deploymentId'], 'String'), '')";
            const rows = await query<WebVitalsRow>(`
                SELECT bucket AS at, metric, sample_path AS path, deploymentId, count() AS samples,
                    quantileExactInclusive(0.75)(value) AS p75
                FROM (
                    SELECT ${bucket} AS bucket, ${wholeWindow ? absent : 'path'} AS sample_path,
                        JSONExtract(properties['metric'], 'String') AS metric,
                        ${deployment} AS deploymentId,
                        toFloat64OrNull(properties['value']) AS value
                    FROM analytics_events FINAL WHERE ${where}
                )
                WHERE isFinite(value) AND value >= 0 AND metric IN (${webVitalMetricSql})
                    AND ({metric:String} = '' OR metric = {metric:String})
                GROUP BY bucket, metric, sample_path, deploymentId
                ORDER BY bucket, metric, sample_path NULLS LAST, deploymentId NULLS LAST LIMIT {limit:UInt64} OFFSET {offset:UInt64}`,
            { ...params, bucketMs: input.bucketMs, metric: input.metric ?? '', limit: limit + 1, offset: input.offset ?? 0 }, input.signal);
            return projectWebVitalsPage(rows, limit);
        },
        async queryReferralChannels(input) {
            const { attribution } = input;
            if (attribution) {
                const { where, params } = selection(input);
                const source = `SELECT name, ${millisecond} AS observedAt, (inserted_at, position) AS observedOrder, id AS observedId,
                    actor_id AS actor, utm_medium, ${referrerHostname} AS host,
                    if(name = '${pageview}', JSONExtractString(properties['${ANALYTICS_PUBLICATION_CAMPAIGN_KEY}']), '') AS landingKey
                    FROM analytics_events FINAL WHERE ${where} AND (name = '${pageview}' OR has({goalEvents:Array(String)}, name))`;
                const { postKeys, goalEvents } = attribution;
                const postWindows = resolveReferralPostWindows(input);
                const selected: Bindings = postWindows ? {
                    postKeys: postWindows.map(window => window.postKey),
                    postStarts: postWindows.map(window => window.since),
                } : postKeys ? { postKeys } : {};
                const rows = await query<ReferralAttributionRow>(referralAttributionSql(source,
                    "uniqExact(nullIf(actor, ''))", postWindows
                        ? { timed: true, predicate: `arrayExists((postKey, postStart) -> postKey = attributedKey AND postStart <= landingAt,
                            {postKeys:Array(String)}, {postStarts:Array(Int64)})` }
                        : postKeys ? { predicate: 'has({postKeys:Array(String)}, attributedKey)' }
                            : discoveredReferralPostLimit(attribution)),
                { ...params, ...selected, goalEvents }, input.signal);
                return projectReferralAttribution({ ...input, attribution }, rows);
            }
            const { where, params } = selection({ ...input, event: pageview });
            const rows = await query<ReferralChannelRow>(`
                SELECT channel, count() AS entries FROM (
                    SELECT ${referralChannelSql} AS channel FROM (
                        SELECT utm_medium, ${referrerHostname} AS host
                        FROM analytics_events FINAL WHERE ${where}
                    )
                ) WHERE channel != '' GROUP BY channel`, params, input.signal);
            return projectReferralChannels(rows);
        },
        queryBreakdown: breakdown,
        async queryOverviewTrends(input) {
            const { where, params } = selection({ ...input, since: input.previousSince });
            const cur = `${millisecond} >= {currentSince:Int64}`;
            const prev = `${millisecond} < {currentSince:Int64}`;
            const pv = `name = '${pageview}'`;
            const rows = await query<{
                bucket: number; isTotal: number;
                curEvents: number; curActors: number;
                prevEvents: number; prevActors: number;
                curPvEvents: number; curPvActors: number;
                prevPvEvents: number; prevPvActors: number;
            }>(`
                SELECT ${bucketExpression(millisecond, input.bucketMs)} AS bucket,
                    grouping(bucket) AS isTotal,
                    toUInt64(countIf(${cur})) AS curEvents,
                    toUInt64(uniqExactIf(nullIf(actor_id, ''), ${cur})) AS curActors,
                    toUInt64(countIf(${prev})) AS prevEvents,
                    toUInt64(uniqExactIf(nullIf(actor_id, ''), ${prev})) AS prevActors,
                    toUInt64(countIf(${cur} AND ${pv})) AS curPvEvents,
                    toUInt64(uniqExactIf(nullIf(actor_id, ''), ${cur} AND ${pv})) AS curPvActors,
                    toUInt64(countIf(${prev} AND ${pv})) AS prevPvEvents,
                    toUInt64(uniqExactIf(nullIf(actor_id, ''), ${prev} AND ${pv})) AS prevPvActors
                FROM analytics_events FINAL WHERE ${where}
                GROUP BY GROUPING SETS ((bucket), ()) ORDER BY bucket`,
            { ...params, currentSince: input.since, bucketMs: input.bucketMs }, input.signal);
            const total = rows.find(row => row.isTotal);
            const bucketRows = rows.filter(row => !row.isTotal);
            const project = (
                totalEvents: number,
                totalActors: number,
                pickEvents: (row: typeof bucketRows[number]) => number,
                pickActors: (row: typeof bucketRows[number]) => number,
            ) => ({
                totalEvents,
                uniqueActors: totalActors || null,
                buckets: bucketRows
                    .filter(row => pickEvents(row) > 0)
                    .map(row => ({ at: row.bucket, events: pickEvents(row), uniqueActors: pickActors(row) || null })),
            });
            return {
                trend: project(total?.curEvents ?? 0, total?.curActors ?? 0, row => row.curEvents, row => row.curActors),
                previous: project(total?.prevEvents ?? 0, total?.prevActors ?? 0, row => row.prevEvents, row => row.prevActors),
                pageviews: project(total?.curPvEvents ?? 0, total?.curPvActors ?? 0, row => row.curPvEvents, row => row.curPvActors),
                previousPageviews: project(total?.prevPvEvents ?? 0, total?.prevPvActors ?? 0, row => row.prevPvEvents, row => row.prevPvActors),
            };
        },
        async queryOverviewBreakdowns(input) {
            const { where, params } = selection(input);
            const ordinaryKinds = input.kinds.filter(kind => kind !== 'referrer');
            const ctes = [`scoped AS (SELECT * FROM analytics_events FINAL WHERE ${where})`];
            const sources: string[] = [];
            if (ordinaryKinds.length) {
                const dimExprs = ordinaryKinds.map(kind => `('${kind}', ${columnByDimension[kind]})`).join(', ');
                sources.push(`SELECT pair.1 AS dim, pair.2 AS key, actor_id
                    FROM (SELECT arrayJoin([${dimExprs}]) AS pair, actor_id FROM scoped)`);
            }
            if (input.kinds.includes('referrer')) {
                const campaignKeys = ANALYTICS_CAMPAIGN_KEYS.map(key => `'${key}'`).join(', ');
                const directPageview = `isNull(referrer) AND isNull(utm_source) AND isNull(utm_medium) AND isNull(utm_campaign)
                    AND NOT hasAny(mapKeys(properties), [${campaignKeys}])`;
                ctes.push(`direct_actors AS (
                    SELECT actor_id FROM scoped
                    WHERE name = '${pageview}' AND actor_id != ''
                    GROUP BY actor_id
                    HAVING countIf(${directPageview}) = count()
                )`);
                sources.push(`SELECT 'referrer' AS dim, referrer AS key, actor_id FROM scoped
                    UNION ALL
                    SELECT 'referrer' AS dim, '${ANALYTICS_DIRECT_SOURCE_KEY}' AS key, actor_id FROM scoped
                    WHERE name = '${pageview}' AND actor_id != ''
                        AND actor_id IN (SELECT actor_id FROM direct_actors)`);
            }
            const rows = await query<{ dim: string; key: string; events: number; actors: number }>(`
                WITH ${ctes.join(',\n')}
                SELECT dim, key, ${counts}
                FROM (${sources.join(' UNION ALL\n')})
                WHERE key IS NOT NULL
                GROUP BY dim, key
                ORDER BY dim ASC, events DESC, key ASC
                LIMIT {limit:UInt64} BY dim`,
            { ...params, limit: input.limit + 1 }, input.signal);
            const byDim = new Map<string, Array<{ key: string; events: number; actors: number }>>();
            for (const row of rows) {
                const list = byDim.get(row.dim) ?? [];
                list.push(row);
                byDim.set(row.dim, list);
            }
            return Object.fromEntries(input.kinds.map(kind => {
                const list = byDim.get(kind) ?? [];
                return [kind, {
                    rows: list.slice(0, input.limit).map(({ key, events, actors }) => ({
                        key, events, uniqueActors: actors || null,
                    })),
                    hasMore: list.length > input.limit,
                }];
            }));
        },
        async queryOverviewVisits(input) {
            const coverage = retentionCoverage(input.since);
            const previousCoverage = retentionCoverage(input.previousSince);
            const { where, params } = selection({ ...visitPageviewWindow({ ...input, since: input.previousSince }), event: pageview });
            const inactivityMs = 30 * 60_000;
            const rows = await query<{ period: 'current' | 'previous'; at: number; visits: number; bounces: number }>(`
                SELECT
                    if(sampledAt >= {currentSince:Int64}, 'current', 'previous') AS period,
                    ${bucketExpression('sampledAt', input.bucketMs)} AS at,
                    COUNT(*) AS visits,
                    SUM(CASE WHEN effectiveNextAt IS NULL OR effectiveNextAt - sampledAt >= ${inactivityMs} THEN 1 ELSE 0 END) AS bounces
                FROM (
                    SELECT
                        sampledAt,
                        previousAt,
                        if(sampledAt < {currentSince:Int64} AND nextAt >= {currentSince:Int64}, NULL, nextAt) AS effectiveNextAt
                    FROM (
                        SELECT ${millisecond} AS sampledAt,
                            lagInFrame(toNullable(sampledAt)) OVER pages AS previousAt,
                            leadInFrame(toNullable(sampledAt)) OVER pages AS nextAt
                        FROM analytics_events FINAL WHERE ${where} AND actor_id != ''
                        WINDOW pages AS (PARTITION BY actor_id ORDER BY sampledAt, inserted_at, position
                            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
                    )
                )
                WHERE sampledAt >= {previousSince:Int64} AND (previousAt IS NULL OR sampledAt - previousAt >= ${inactivityMs})
                GROUP BY period, at ORDER BY period, at`,
            { ...params, previousSince: input.previousSince, currentSince: input.since, bucketMs: input.bucketMs }, input.signal);
            return {
                current: { ...projectVisits(rows.filter(row => row.period === 'current').map(({ at, visits, bounces }) => ({ at, visits, bounces }))), ...coverage },
                previous: { ...projectVisits(rows.filter(row => row.period === 'previous').map(({ at, visits, bounces }) => ({ at, visits, bounces }))), ...previousCoverage },
            };
        },
        async queryRetention(input) {
            const { where, params } = selection(input);
            const retention = retentionQuery(input, {
                actorDays: dayMs => `SELECT DISTINCT actor_id AS actor, intDiv(${millisecond}, ${dayMs}) AS day
                    FROM analytics_events FINAL WHERE ${where} AND actor_id != ''`,
                requestedOffset: 'has({dayOffsets:Array(Int64)}, dayOffset)',
                lastDay: '{lastDay:Int64}',
            });
            const { dayOffsets, lastDay } = retention;
            const rows = await query<RetentionRow>(retention.query, { ...params, lastDay, dayOffsets }, input.signal);
            return projectRetention(rows, dayOffsets, lastDay);
        },
        async queryVisits(input) {
            const coverage = retentionCoverage(input.since);
            const { where, params } = selection({ ...visitPageviewWindow(input), event: pageview });
            const sql = visitMetricsSql(`
                SELECT ${millisecond} AS sampledAt,
                    lagInFrame(toNullable(sampledAt)) OVER pages AS previousAt,
                    leadInFrame(toNullable(sampledAt)) OVER pages AS nextAt
                FROM analytics_events FINAL WHERE ${where} AND actor_id != ''
                WINDOW pages AS (PARTITION BY actor_id ORDER BY sampledAt, inserted_at, position
                    ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)`,
            '{windowStart:Int64}', bucketExpression('sampledAt', input.bucketMs));
            const buckets = await query<AnalyticsVisitMetrics['buckets'][number]>(sql, {
                ...params, windowStart: input.since, bucketMs: input.bucketMs,
            }, input.signal);
            return { ...projectVisits(buckets), ...coverage };
        },
        async queryVersionComparison(input) {
            const cutoff = retainedSince(input.readAt);
            if (cutoff !== undefined) input = withRetentionGap(input, cutoff);
            const through = evidenceThrough(input);
            if (through <= input.enrollmentStartsAt) return projectVersionComparison(input, []);
            const { dialect, params } = versionDialect(input);
            const comparison = comparisonQuery(input, dialect);
            const querySpec = 'flag' in input ? { ...comparison, source: 'grouped' } : withComparisonArrivals(input, dialect, comparison);
            const rows = await query<Parameters<typeof querySpec.project>[0][number]>(
                `${querySpec.grouped} SELECT * FROM ${querySpec.source} ORDER BY at, version`, params, input.signal);
            return projectVersionComparison(input, querySpec.project(rows), 'flag' in input ? [] : comparisonArrivals(rows, input));
        },
        async queryVersionBreakdown(input): ReturnType<AnalyticsStore['queryVersionBreakdown']> {
            input.signal?.throwIfAborted();
            const cutoff = retainedSince(input.readAt);
            if (versionEvidenceExpired(input, cutoff)) return { kind: 'breakdown', status: 'no-longer-kept' };
            const { dialect, params } = versionDialect(input, input.dimension);
            const spec = versionBreakdownQuery(input, dialect);
            type Row = Parameters<typeof spec.project>[0][number] & { assignedAll: number };
            const rows = await query<Row>(`${spec.sql} SELECT * FROM candidates ORDER BY ${spec.order}`, params, input.signal);
            if (!input.offset && versionEvidenceExpired(input, cutoff, rows[0]?.assignedAll ?? 0)) {
                return { kind: 'breakdown', status: 'no-longer-kept' };
            }
            return { kind: 'breakdown', status: 'ready', hasMore: rows.length > input.limit,
                rows: spec.project(rows.slice(0, input.limit)) };
        },
        async queryVersionWay(input): ReturnType<AnalyticsStore['queryVersionWay']> {
            input.signal?.throwIfAborted();
            const cutoff = retainedSince(input.readAt);
            if (versionEvidenceExpired(input, cutoff)) return { kind: 'way', status: 'no-longer-kept' };
            const { dialect, params } = versionDialect(input);
            const spec = versionWayQuery(input, dialect);
            type Row = Parameters<typeof spec.project>[0][number];
            const rows = await query<Row>(spec.sql, params, input.signal);
            if (versionEvidenceExpired(input, cutoff, rows.reduce((total, row) => total + row.assigned, 0))) {
                return { kind: 'way', status: 'no-longer-kept' };
            }
            return { kind: 'way', status: 'ready', steps: spec.project(rows) };
        },
        async queryGoalRate(input) {
            input.signal?.throwIfAborted();
            const keepsDays = options.retentionDays ?? null;
            const cohort = goalRateCohort(input, retainedSince(input.readAt));
            if (!cohort) return { visitors: 0, reached: 0, keepsDays, range: null };
            const { range, observedUntil } = cohort;
            const { where, params } = selection({ partition: input.partition, since: range.since, until: observedUntil });
            const goal = matchesStep(input.goal, 0, '{goalEvent:String}', params);
            const visitor = input.visitors && deploymentVersionVisitorAnalyticsFilterV1(input.visitors);
            const audience = visitor
                ? `AND argMinIf(tuple(${visitor[0]}), eventOrder, name = '${pageview}').1 = {visitorValue:String}` : '';
            const [counts] = await query<{ visitors: number; reached: number }>(`
                SELECT count() AS visitors,
                    countIf(arrayExists(event -> event > firstView AND event.1 - firstView.1 < {withinMs:Int64}, goals)) AS reached
                FROM (
                    WITH tuple(${millisecond}, inserted_at, position) AS eventOrder
                    SELECT minIf(eventOrder, name = '${pageview}') AS firstView,
                        groupArrayIf(eventOrder, ${goal}) AS goals
                    FROM analytics_events FINAL
                    WHERE ${where} AND actor_id != '' AND name IN ('${pageview}', {goalEvent:String})
                    GROUP BY actor_id
                    HAVING countIf(name = '${pageview}' AND ${millisecond} < {cohortUntil:Int64}) > 0 ${audience}
                )`, { ...params, goalEvent: input.goal.event, cohortUntil: range.until, withinMs: input.withinMs,
                    ...(visitor && { visitorValue: visitor[1] }) }, input.signal);
            return { ...counts!, keepsDays, range };
        },
        async queryFunnel(input) {
            if (!input.steps.length) return { steps: [], medianSecondsToConvert: null };
            const { where, params } = selection(input);
            const eventNames = input.steps.map(({ event }, index) => {
                params[`step${index}_event`] = event;
                return `{step${index}_event:String}`;
            });
            const matches = input.steps.map((step, index) => matchesStep(step, index, eventNames[index]!, params));
            // windowFunnel can find possible conversions, but cannot distinguish ingest order
            // within a millisecond or ensure that overlapping step rules consume distinct events.
            // Use its first two steps to skip the ordered scan for actors who cannot convert.
            const bucketMs = input.bucketMs;
            if (bucketMs !== undefined) params.bucketMs = bucketMs;
            const bucket = bucketMs === undefined ? 'toInt64(0)' : bucketExpression(millisecond, bucketMs);
            const rolling = input.rollingWindowDays !== undefined;
            if (rolling) {
                params.windowDays = input.rollingWindowDays!;
                params.firstBucket = Math.ceil(input.since / bucketMs!) * bucketMs!;
                params.lastBucket = input.until - input.rollingWindowDays! * bucketMs!;
            }
            const windowBuckets = rolling ? `
                ARRAY JOIN arrayMap(offset -> ${bucket} - toInt64(offset) * {bucketMs:Int64},
                    range({windowDays:UInt64})) AS readingStart` : '';
            const completeWindow = rolling
                ? 'AND readingStart >= {firstBucket:Int64} AND readingStart <= {lastBucket:Int64}' : '';
            const progress = `
                SELECT bucket, if(prefix = 1, [toUInt64(0)], arrayFold(
                    (progress, event) -> if(event.4[length(progress) + 1], arrayPushBack(progress, event.1), progress),
                    arraySort(event -> (event.1, event.2, event.3), events), CAST([], 'Array(UInt64)')
                )) AS times
                FROM (
                    WITH [${matches.map(match => `(${match})`).join(', ')}] AS matches
                    SELECT ${rolling ? 'readingStart' : bucket} AS bucket, windowFunnel({duration:UInt64})(toUInt64(toUnixTimestamp64Milli(at)),
                        matches[1], matches[2]) AS prefix,
                        groupArray((toUInt64(${millisecond}), inserted_at, position, matches)) AS events
                    FROM analytics_events FINAL ${windowBuckets}
                    WHERE ${where} AND actor_id != '' ${completeWindow}
                        AND name IN (${eventNames.join(', ')})
                        AND arrayExists(match -> match, matches)
                    GROUP BY actor_id, bucket HAVING prefix > 0
                )`;
            const scope = { ...params, duration: input.until - input.since, finalStep: input.steps.length };
            if (bucketMs !== undefined) {
                const conversionBuckets = await query<{ at: number; conversionFromStart: number; sampleCount: number }>(`
                    SELECT bucket AS at, countIf(length(times) = {finalStep:UInt64}) / count() AS conversionFromStart,
                        count() AS sampleCount
                    FROM (${progress}) GROUP BY bucket ORDER BY bucket`, scope, input.signal);
                return { steps: [], medianSecondsToConvert: null, conversionBuckets };
            }
            const rows = await query<{ bucket: number; step: number; actors: number; median: number | null; conversionMedian: number | null }>(`
                SELECT bucket, step, count() AS actors,
                    if(step = 1, NULL, quantileExactInclusive(0.5)(elapsed) / 1000.) AS median,
                    if(step = {finalStep:UInt64} AND step > 1,
                        quantileExactInclusive(0.5)(elapsedFromStart) / 1000., NULL) AS conversionMedian
                FROM (${progress})
                ARRAY JOIN arrayEnumerate(times) AS step, arrayDifference(times) AS elapsed,
                    arrayMap(time -> time - times[1], times) AS elapsedFromStart
                GROUP BY bucket, step ORDER BY bucket, step`, scope, input.signal);
            const byStep = new Map(rows.map(row => [row.step - 1, row]));
            const start = byStep.get(0)?.actors ?? 0;
            return { steps: input.steps.map(({ event }, index) => {
                const actors = byStep.get(index)?.actors ?? 0;
                const previous = byStep.get(index - 1)?.actors ?? 0;
                return { index, event, actors, conversionFromStart: start ? actors / start : 0,
                    dropoffFromPrevious: previous ? (previous - actors) / previous : 0,
                    medianSecondsFromPrevious: byStep.get(index)?.median ?? null };
            }), medianSecondsToConvert: byStep.get(input.steps.length - 1)?.conversionMedian ?? null };
        },
        queryLivePartitionCounts(partitions, until, signal) {
            const { since } = liveWindow(until);
            return query<{ partition: string; events: number; pageviews: number }>(`
                SELECT partition, count() AS events, countIf(name = '${pageview}') AS pageviews
                FROM analytics_events FINAL WHERE partition IN {partitions:Array(String)} AND ${productEventPredicate}
                    AND at >= fromUnixTimestamp64Milli({since:Int64}) AND at < fromUnixTimestamp64Milli({until:Int64})
                GROUP BY partition`, { partitions, since, until }, signal, requestTimeoutMs);
        },
        async queryLive({ partition, until, signal }) {
            const { since, end } = liveWindow(until);
            const window = { partition, since, until, signal };
            const { where, params } = selection(window);
            const [{ buckets }, { rows: activePages }, recentEvents] = await Promise.all([
                trend({ ...window, bucketMs: minute }),
                breakdown({ ...window, dimension: { kind: 'path' }, limit: liveActivePageLimit,
                    filters: [{ kind: 'event', operator: 'is', value: pageview }] }),
                query<{ id: string; sampled_at: number; name: string; path: string | null }>(`
                    SELECT id, ${millisecond} AS sampled_at, name, path FROM analytics_events FINAL
                    WHERE ${where} AND name != '${webVitalEvent}' ORDER BY at DESC, inserted_at DESC, position DESC LIMIT 6`, params, signal),
            ]);
            const byTime = new Map<number, Bucket>(buckets.map(bucket => [bucket.at, bucket]));
            return { since, until, buckets: Array.from({ length: (end - since) / minute }, (_, index) => {
                const at = since + index * minute;
                return byTime.get(at) ?? { at, events: 0, uniqueActors: null };
            }), activePages, recentEvents: recentEvents.map(({ sampled_at, ...event }) => ({ ...event, at: sampled_at })) };
        },
        listCatalog,
        lastSampleAt,
        async exportEvents(input) {
            const { where, params } = selection(input);
            type Row = Omit<AnalyticsExportEvent, 'properties' | 'at'> & { event_at: number; encodedProperties: Record<string, string> };
            const rows = await query<Row>(`SELECT id, ${millisecond} AS event_at, name, path, referrer, nullIf(actor_id, '') AS actorId,
                service_name AS serviceName, service_version AS serviceVersion, utm_source, utm_medium, utm_campaign,
                device, browser, os, properties AS encodedProperties
                FROM analytics_events FINAL WHERE ${where}
                ORDER BY analytics_events.at, id LIMIT {limit:UInt64} OFFSET {offset:UInt64}`,
            { ...params, limit: input.limit + 1, offset: input.offset ?? 0 }, input.signal);
            return projectAnalyticsExport(input, rows.slice(0, input.limit).map(({ event_at, encodedProperties, ...row }) => ({
                ...row, at: event_at, ...(Object.keys(encodedProperties).length ? {
                    properties: Object.fromEntries(Object.entries(encodedProperties).map(([key, value]) => [
                        key, JSON.parse(value) as string | number | boolean,
                    ])),
                } : {}),
            })), rows.length > input.limit);
        },
        async deleteActor(partition, actorId, prepare) {
            return serializeClear(async () => {
                // Use the store's INSERT clock to exclude arrivals after the erasure starts.
                const [clock] = await lookup<{ beforeNs: string }>('SELECT toString(toUnixTimestamp64Nano(now64(9))) AS beforeNs', {});
                if (typeof clock?.beforeNs !== 'string' || !/^\d+$/u.test(clock.beforeNs)) throw httpError();
                const params = { partition, actorId, beforeNs: clock.beforeNs };
                await prepare?.(ids => lookupEventIds(
                    `${erasureScope} AND (actor_id = {actorId:String} OR (${linkedAnonymous(`(${actorVisitorLinks})`)}))`,
                    params, ids,
                ));
                const links = await query<{ identity: string }>(actorVisitorLinks, params);
                async function erase(where: string, bindings: Bindings) {
                    const [row] = await query<{ deleted: number }>(`SELECT count() AS deleted FROM analytics_events FINAL WHERE ${where}`, bindings);
                    await request(`ALTER TABLE analytics_events DELETE WHERE ${where} SETTINGS mutations_sync = 1`, bindings);
                    return row?.deleted ?? 0;
                }
                let deleted = 0;
                // Record the identities before mutating, and retain the actor rows until linked erasure finishes.
                for (const ids of lookupIdSlices(links.map(({ identity }) => identity))) {
                    deleted += await erase(`${erasureScope} AND ${linkedAnonymous('{ids:Array(String)}')}`, { ...params, ids });
                }
                deleted += await erase(erasureActor, params);
                if (deleted) options.publish?.(partition);
                return { deleted };
            });
        },
        async listPartitions(prefix) {
            const rows = await query<{ partition: string }>(
                'SELECT DISTINCT partition FROM analytics_events WHERE startsWith(partition, {prefix:String})', { prefix });
            return rows.map(({ partition }) => partition);
        },
        async clear(partition) {
            return serializeClear(async () => {
                if (await lastSampleAt(partition, true) === null) return;
                await request('ALTER TABLE analytics_events DELETE WHERE partition = {partition:String} SETTINGS mutations_sync = 1',
                    { partition });
                options.publish?.(partition);
            });
        },
        async close() { await serializeClear(async () => {}); },
    };
}
