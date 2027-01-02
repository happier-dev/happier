import { metricPeriodAlignment } from '@happier-dev/plugin-sdk/database';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits, type DaemonDatabase,
    type DaemonDatabaseMigrationReadTransaction, type DaemonDatabaseMigrationTransaction,
    type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import type { AnalyticsBreakdownDimensionV1, AnalyticsFunnelStepV1 } from '@happier-dev/database-protocol';
import { deploymentVersionVisitorAnalyticsFilterV1 } from '@happier-dev/plugin-sdk/database';
import { ANALYTICS_CAMPAIGN_KEYS, ANALYTICS_DIRECT_SOURCE_KEY, ANALYTICS_PUBLICATION_CAMPAIGN_KEY } from '@happier-dev/analytics/attribution';
import { sizedCapturePage } from '../store/capturePage.js';
import { captureUpsert, writeCaptureRows } from '../store/writeRows.js';
import { liveActivePageLimit, projectAnalyticsExport, type AnalyticsExportEvent, type AnalyticsStore, type AnalyticsWindow } from './types.js';
import { projectRetention, retentionQuery, type RetentionRow } from './retention.js';
import { discoveredReferralPostLimit, pageview, projectReferralAttribution, projectReferralChannels, referralAttributionSql, referralChannelSql, resolveReferralPostWindows,
    type ReferralAttributionRow, type ReferralChannelRow } from './attribution.js';
import { projectVersionComparison, evidenceThrough, withRetentionGap, type ScopedVersionComparisonQuery } from './versionComparison.js';
import { goalRateCohort } from './goalRate.js';
import { comparisonArrivals, comparisonQuery, withComparisonArrivals, versionBreakdownQuery, versionCohortDayMs, versionEvidenceExpired, versionWayQuery,
    versionContextScope, type VersionBreakdownDimension } from './versionComparisonQuery.js';
import { botTrafficDayMs, botTrafficPageSize, botVisitEvent, productEventPredicate, projectBotTrafficPage, type BotTrafficRow } from './botTraffic.js';
import { selectWebVitalSamples, webVitalEvent, webVitalMetricSql, webVitalPageSize, type WebVitalsRow } from './webVitals.js';
import { projectVisits, visitMetricsSql, visitPageviewWindow, type AnalyticsVisitMetrics } from './visits.js';
import { catalogArrivalDays, catalogArrivalPage, missingEventName } from './catalogArrivalHistory.js';
import type { AnalyticsCatalogNames, AnalyticsCatalogNamesInput, AnalyticsPageEventObservation, Page } from './types.js';

export const analyticsDatabaseDefinition = {
    migrations: [{ version: 1, id: 'analytics-events', async up(tx: DaemonDatabaseMigrationTransaction) {
        await tx.execute(`CREATE TABLE analyticsEvents (
            partition TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, name TEXT NOT NULL,
            path TEXT, referrer TEXT, actorId TEXT, serviceName TEXT, serviceVersion TEXT,
            utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, device TEXT, browser TEXT, os TEXT,
            properties TEXT, PRIMARY KEY (partition, id)
        )`);
        await tx.execute('CREATE INDEX analyticsEventsTime ON analyticsEvents (partition, at)');
        await tx.execute('CREATE INDEX analyticsEventsNameTime ON analyticsEvents (partition, name, at)');
        await tx.execute('CREATE INDEX analyticsEventsActorTime ON analyticsEvents (partition, actorId, at) WHERE actorId IS NOT NULL');
        await tx.execute('CREATE INDEX analyticsEventsRetention ON analyticsEvents (at)');
    } }, { version: 2, id: 'analytics-version-context', async up(tx: DaemonDatabaseMigrationTransaction) {
        await tx.execute('ALTER TABLE analyticsEvents ADD COLUMN versionContext TEXT');
    } }],
    incumbentQueryFixture: { id: 'analytics-readable', async run(tx: DaemonDatabaseMigrationReadTransaction) {
        await tx.query('SELECT partition, id, at FROM analyticsEvents LIMIT 1');
    } },
    retentionClass: 'analytics',
    retention: [{ table: 'analyticsEvents', timeColumn: 'at', changeKeyColumn: 'partition' }],
} as const;

const minute = 60_000;
const liveMinutes = 30;
const fields = ['id', 'at', 'name', 'path', 'referrer', 'actorId', 'serviceName', 'serviceVersion',
    'utm_source', 'utm_medium', 'utm_campaign', 'device', 'browser', 'os'] as const;
const eventInsert = captureUpsert('analyticsEvents', ['partition', ...fields, 'properties', 'versionContext'],
    'ON CONFLICT(partition, id) DO NOTHING');
const columnByDimension = {
    event: 'name', path: 'path', referrer: 'referrer', utm_source: 'utm_source', utm_medium: 'utm_medium',
    utm_campaign: 'utm_campaign', device: 'device', browser: 'browser', os: 'os', release: 'serviceVersion', service: 'serviceName',
    entry: 'path', exit: 'path',
} as const;

function dimensionValue(dimension: AnalyticsBreakdownDimensionV1) {
    if (dimension.kind === 'property') {
        return { sql: '(SELECT value FROM json_each(properties) WHERE key = ?)', params: [dimension.key] };
    }
    const column = columnByDimension[dimension.kind];
    return { sql: column, params: [] };
}

function versionDialect(input: ScopedVersionComparisonQuery, dimension?: VersionBreakdownDimension) {
    const through = evidenceThrough(input);
    const field = dimension === 'entry' || dimension === 'next' ? undefined : dimension ?? ('visitorGroup' in input && input.visitorGroup ? 'device' : undefined);
    // The attribution and arrival scopes reuse the same bound Environment and time window.
    const { where, params } = selection({ partition: input.partition, since: input.enrollmentStartsAt, until: through },
        'product', ['?1', '?2', '?3']);
    const bind = (value: string | number) => {
        params.push(value);
        return `?${params.length}`;
    };
    const dialect = {
        arrivalScope: `SELECT name, path, properties, versionContext IS NOT NULL AS hasVersion
            FROM analyticsEvents WHERE ${where}`,
        scope: `SELECT events.name, events.path, events.properties, events.id AS eventId, events.at AS sampleAt,
            ${field ? `events.${field},` : ''}
            ctx.value ->> 'visitorId' AS visitorId, ctx.value ->> 'version' AS contextVersion,
            ctx.value ->> 'outcome' AS outcome
            FROM (SELECT * FROM analyticsEvents WHERE ${where} AND versionContext IS NOT NULL) AS events
            CROSS JOIN json_each(events.versionContext) AS ctx
            WHERE ${versionContextScope(input, bind, name => `ctx.value ->> '${name}'`)}`,
        bind,
        firstValue: (field: string, window: string) => `FIRST_VALUE(${field}) OVER (${window})`,
        day: (timestamp: string) => `(${timestamp} / ${versionCohortDayMs}) * ${versionCohortDayMs}`,
        matches: (step: AnalyticsFunnelStepV1) => matchesStep(bind(JSON.stringify(step))),
        numericProperty: (key: string) => `(SELECT p.value FROM json_each(properties) p
            WHERE p.key = ${bind(key)} AND p.type IN ('real', 'integer'))`,
    };
    return { dialect, params };
}

function selection(
    input: AnalyticsWindow & { event?: string }, audience: 'product' | 'bot' = 'product',
    [partition, since, until]: readonly [string, string, string] = ['?', '?', '?'],
) {
    const params: DaemonDatabaseValue[] = [input.partition, input.since, input.until];
    const clauses = [`partition = ${partition}`, `at >= ${since}`, `at < ${until}`];
    if (audience === 'product') clauses.push(productEventPredicate);
    const event = audience === 'bot' ? botVisitEvent : input.event;
    if (input.serviceName !== undefined) { clauses.push('serviceName = ?'); params.push(input.serviceName); }
    if (event !== undefined) { clauses.push('name = ?'); params.push(event); }
    const versionFilters = input.filters?.filter(filter => filter.kind === 'version') ?? [];
    for (const filter of input.filters ?? []) {
        if (filter.kind === 'version') continue;
        if (filter.kind === 'test') {
            const versions = versionFilters.map(version => `AND (ctx.value ->> 'version') ${version.operator === 'is' ? 'IS' : 'IS NOT'} ?`);
            const match = `EXISTS (SELECT 1 FROM json_each(versionContext) AS ctx
                WHERE ctx.value ->> 'kind' = 'test' AND ctx.value ->> 'testId' = ? ${versions.join(' ')})`;
            clauses.push(filter.operator === 'is' ? match : `NOT ${match}`);
            params.push(filter.value, ...versionFilters.map(version => version.value));
            continue;
        }
        if (filter.kind === 'property') {
            // Compare JSON types too, since SQLite exposes true and 1 as the same SQL integer.
            const match = 'EXISTS (SELECT 1 FROM json_each(properties) p JOIN json_each(?) v ON p.type = v.type AND p.value = v.value WHERE p.key = ?)';
            clauses.push(filter.operator === 'is' ? match : `NOT ${match}`);
            params.push(JSON.stringify([filter.value]), filter.key);
        } else {
            clauses.push(`${dimensionValue(filter).sql} ${filter.operator === 'is' ? 'IS' : 'IS NOT'} ?`);
            params.push(filter.value);
        }
    }
    return { where: clauses.join(' AND '), params };
}

function matchesStep(rule: string) {
    return `name = ${rule} ->> 'event' AND (
        ${rule} -> 'propertyFilter' IS NULL
        OR (${rule} ->> '$.propertyFilter.key' = 'path' AND path = ${rule} ->> '$.propertyFilter.value')
        OR EXISTS (
            SELECT 1 FROM json_each(properties) p WHERE p.key = ${rule} ->> '$.propertyFilter.key'
            AND p.type = json_type(${rule}, '$.propertyFilter.value') AND p.value = ${rule} ->> '$.propertyFilter.value'
        )
    )`;
}

type Counts = { events: number; actors: number };
const counts = 'COUNT(*) AS events, COUNT(DISTINCT actorId) AS actors';
const distinctActors = (actors: number) => actors || null;
const referrerAuthority = `CASE WHEN instr(referrer, '://') > 0
    THEN substr(referrer, instr(referrer, '://') + 3) ELSE referrer END`;
const referrerAddress = `substr(authority, 1, instr(authority || '/', '/') - 1)`;
const referrerHostname = `lower(rtrim(substr(address, 1, instr(address || ':', ':') - 1), '.'))`;

async function readTimeBucketPages<Row extends { at: number }>(
    input: AnalyticsWindow & { bucketMs: number },
    read: (since: number) => Promise<readonly Row[]>,
): Promise<Row[]> {
    const buckets: Row[] = [];
    let since = input.since;
    while (since < input.until) {
        const page = await read(since);
        buckets.push(...page);
        if (page.length < limits.maximumResultRows) break;
        since = page[page.length - 1]!.at + input.bucketMs;
    }
    return buckets;
}

function bucketExpression(timestamp: string, bucketMs: number) {
    const { epoch } = metricPeriodAlignment(bucketMs);
    return `CAST((${timestamp} - (${epoch})) / ? AS INTEGER) * ? + (${epoch})`;
}

export function createSqliteAnalyticsStore(
    database: DaemonDatabase,
    publish: (partition: string) => void,
    retentionDays?: number,
): AnalyticsStore {
    function retainedSince(readAt: number) {
        return retentionDays === undefined ? undefined : readAt - retentionDays * versionCohortDayMs + 1;
    }

    function retentionCoverage(since: number): { retainedSince?: number } {
        const cutoff = retainedSince(Date.now());
        return cutoff !== undefined && since < cutoff ? { retainedSince: cutoff } : {};
    }

    async function queryVisits(input: Parameters<AnalyticsStore['queryVisits']>[0]) {
        const coverage = retentionCoverage(input.since);
        const buckets = await readTimeBucketPages(input, since => {
            const { where, params } = selection({ ...visitPageviewWindow({ ...input, since }), event: pageview });
            const sql = visitMetricsSql(`
                SELECT at AS sampledAt, LAG(at) OVER pages AS previousAt, LEAD(at) OVER pages AS nextAt
                FROM analyticsEvents WHERE ${where} AND actorId != ''
                WINDOW pages AS (PARTITION BY actorId ORDER BY at, rowid)`, '?', bucketExpression('sampledAt', input.bucketMs));
            return database.query<AnalyticsVisitMetrics['buckets'][number]>(`${sql} LIMIT ?`,
                [input.bucketMs, input.bucketMs, ...params, since, limits.maximumResultRows]);
        });
        return { ...projectVisits(buckets), ...coverage };
    }

    async function readTrendBuckets(input: AnalyticsWindow & { bucketMs: number }, selected: ReturnType<typeof selection>) {
        const { where, params } = selected;
        const buckets = await readTimeBucketPages(input, since =>
            database.query<Counts & { at: number }>(`
                SELECT ${bucketExpression('at', input.bucketMs)} AS at, ${counts}
                FROM analyticsEvents WHERE ${where} AND at >= ?
                GROUP BY 1 ORDER BY 1 LIMIT ?`,
            [input.bucketMs, input.bucketMs, ...params, since, limits.maximumResultRows]));
        return buckets.map(row => ({ at: row.at, events: row.events, uniqueActors: distinctActors(row.actors) }));
    }

    const breakdown = async (input: Parameters<AnalyticsStore['queryBreakdown']>[0]) => {
        const { where, params } = selection(input);
        const kind = input.dimension.kind;
        const isEndpoint = kind === 'entry' || kind === 'exit';
        const dimension = input.dimension;
        const typedProperty = dimension.kind === 'property' && dimension.scalarValues === true ? dimension : null;
        const value = dimensionValue(dimension);
        const order = kind === 'exit' ? 'DESC' : 'ASC';
        let source: string;
        let bindings: DaemonDatabaseValue[];
        if (typedProperty) {
            source = `SELECT property.value AS key, property.type AS propertyType, actorId, 1 AS position
                FROM (SELECT properties, actorId FROM analyticsEvents WHERE ${where}) scoped,
                    json_each(scoped.properties) property WHERE property.key = ?`;
            bindings = [...params, typedProperty.key];
        } else if (kind === 'referrer') {
            const campaignKeys = ANALYTICS_CAMPAIGN_KEYS.map(key => `'${key}'`).join(', ');
            const directPageview = `referrer IS NULL AND utm_source IS NULL AND utm_medium IS NULL AND utm_campaign IS NULL
                AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(properties, '{}')) property WHERE property.key IN (${campaignKeys}))`;
            source = `SELECT ${value.sql} AS key, actorId, 1 AS position FROM analyticsEvents WHERE ${where}
                UNION ALL
                SELECT '${ANALYTICS_DIRECT_SOURCE_KEY}' AS key, actorId, 1 AS position
                FROM analyticsEvents
                WHERE ${where} AND name = '${pageview}' AND actorId IS NOT NULL AND actorId <> ''
                    AND actorId IN (
                        SELECT actorId FROM analyticsEvents
                        WHERE ${where} AND name = '${pageview}' AND actorId IS NOT NULL AND actorId <> ''
                        GROUP BY actorId
                        HAVING SUM(CASE WHEN ${directPageview} THEN 0 ELSE 1 END) = 0
                    )`;
            bindings = [...params, ...params, ...params];
        } else {
            source = isEndpoint ? `SELECT path AS key, actorId, ROW_NUMBER() OVER (PARTITION BY actorId ORDER BY at ${order}, rowid ${order}) AS position
                FROM analyticsEvents WHERE ${where} AND name = '${pageview}' AND path IS NOT NULL AND actorId IS NOT NULL`
                : `SELECT ${value.sql} AS key, actorId, 1 AS position FROM analyticsEvents WHERE ${where}`;
            bindings = [...value.params, ...params];
        }
        // Keep SQLite's scalar type in the grouping. Read numbers as doubles, matching the ingest wire and avoiding unsafe SQLite integers.
        const projection = typedProperty
            ? "CASE WHEN propertyType IN ('integer', 'real') THEN CAST(key AS REAL) ELSE key END AS key, propertyType"
            : 'CAST(key AS TEXT) AS key, NULL AS propertyType';
        const group = typedProperty ? 'propertyType, key' : 'CAST(key AS TEXT)';
        const rows = await database.query<Counts & { key: string | number; propertyType: string | null }>(`
            SELECT ${projection}, ${counts} FROM (${source})
            WHERE position = 1 AND key IS NOT NULL GROUP BY ${group}
            ORDER BY events DESC, key ASC, propertyType ASC LIMIT ? OFFSET ?`,
        [...bindings, input.limit + 1, input.offset ?? 0]);
        return { rows: rows.slice(0, input.limit).map(({ key, events, actors, propertyType }) => {
            const counts = { events, uniqueActors: distinctActors(actors) };
            if (!typedProperty) return { key: String(key), ...counts };
            const propertyValue = propertyType === 'true' || propertyType === 'false' ? propertyType === 'true' : key;
            return { key: JSON.stringify(propertyValue), propertyValue, ...counts };
        }), hasMore: rows.length > input.limit };
    };

    async function listCatalog(input: AnalyticsCatalogNamesInput): Promise<AnalyticsCatalogNames>;
    async function listCatalog(input: AnalyticsWindow & Page & { kind: 'properties'; event?: string }): Promise<{ propertyKeys: string[]; hasMore: boolean }>;
    async function listCatalog(input: AnalyticsCatalogNamesInput | (AnalyticsWindow & Page & { kind: 'properties'; event?: string })) {
        input.signal?.throwIfAborted();
        const observations = input.kind === 'names' && input.pageEventObservations;
        const { where, params } = selection(observations ? { ...input, event: missingEventName } : input);
        const paging = [...params, input.limit + 1, input.offset ?? 0];
        if (observations) {
            const rows = await database.query<AnalyticsPageEventObservation>(`
                SELECT json_extract(properties, '$.ruleId') AS ruleId, MAX(at) AS sinceMs
                FROM analyticsEvents WHERE ${where} AND json_type(properties, '$.ruleId') = 'text' AND ruleId <> ''
                GROUP BY ruleId ORDER BY ruleId LIMIT ? OFFSET ?`, paging);
            return { events: [], pageEventObservations: rows.slice(0, input.limit), hasMore: rows.length > input.limit };
        }
        if (input.kind === 'names') {
            const days = input.arrivalHistory ? catalogArrivalDays(input.until) : [];
            const history = input.arrivalHistory
                ? `, MAX(at) AS lastArrivedAtMs, json_array(${days.map(() => 'COUNT(*) FILTER (WHERE at >= ? AND at < ?)').join(', ')}) AS dailyCounts`
                : '';
            const rows = await database.query<{ name: string; count: number; lastArrivedAtMs?: number; dailyCounts?: string }>(`
                SELECT name, COUNT(*) AS count${history} FROM analyticsEvents WHERE ${where}
                GROUP BY name ORDER BY count DESC, name LIMIT ? OFFSET ?`, [...days.flatMap(day => [day.start, day.end]), ...paging]);
            const events = rows.slice(0, input.limit).map(({ dailyCounts, ...row }) =>
                dailyCounts === undefined ? row : { ...row, days: JSON.parse(dailyCounts) as number[] });
            return catalogArrivalPage(input, events, rows.length > input.limit);
        }
        const rows = await database.query<{ key: string }>(`
            SELECT DISTINCT p.key FROM analyticsEvents, json_each(properties) p WHERE ${where} AND p.key <> ''
            ORDER BY p.key LIMIT ? OFFSET ?`, paging);
        return { propertyKeys: rows.slice(0, input.limit).map(row => row.key), hasMore: rows.length > input.limit };
    }

    return {
        async ingest(partition, events) {
            if (!events.length) return { accepted: 0 };
            function* rows() {
                for (const event of events) {
                    yield [partition, ...fields.map(field => event[field] ?? null),
                        event.properties ? JSON.stringify(event.properties) : null,
                        event.versionContext?.length ? JSON.stringify(event.versionContext) : null];
                }
            }
            const accepted = await database.transaction(tx => writeCaptureRows(tx, eventInsert, rows()));
            if (accepted) publish(partition);
            return { accepted };
        },
        async queryTrend(input) {
            const coverage = retentionCoverage(input.since);
            const selected = selection(input);
            const [[total], buckets] = await Promise.all([
                database.query<Counts>(`SELECT ${counts} FROM analyticsEvents WHERE ${selected.where}`, selected.params),
                readTrendBuckets(input, selected),
            ]);
            return { totalEvents: total!.events, uniqueActors: distinctActors(total!.actors), buckets, ...coverage };
        },
        async queryBotTraffic(input) {
            const { where, params } = selection(input, 'bot');
            const limit = input.limit ?? botTrafficPageSize;
            const rows = await database.query<Omit<BotTrafficRow, 'at'> & { day: number }>(`
                SELECT ${bucketExpression('at', botTrafficDayMs)} AS day,
                    json_extract(properties, '$.family') AS family,
                    json_extract(properties, '$.purpose') AS purpose, COUNT(*) AS count
                FROM analyticsEvents WHERE ${where}
                GROUP BY day, family, purpose
                ORDER BY day, family, purpose LIMIT ? OFFSET ?`,
            [botTrafficDayMs, botTrafficDayMs, ...params, limit + 1, input.offset ?? 0]);
            return projectBotTrafficPage(rows.map(({ day, ...row }) => ({ ...row, at: day })), limit);
        },
        async queryWebVitals(input) {
            const { where, params } = selection(selectWebVitalSamples(input));
            const limit = input.limit ?? webVitalPageSize;
            const wholeWindow = input.groupBy === 'window';
            const bucket = wholeWindow ? '?' : bucketExpression('at', input.bucketMs);
            const bucketParams = wholeWindow ? [input.since] : [input.bucketMs, input.bucketMs];
            const deployment = input.groupBy !== undefined ? 'NULL' : `CASE WHEN json_type(properties, '$.deploymentId') = 'text'
                THEN NULLIF(json_extract(properties, '$.deploymentId'), '') END`;
            const order = 'at, metric, path NULLS LAST, deploymentId NULLS LAST';
            const rows = await database.query<WebVitalsRow & { hasOlder: 0 | 1 }>(`
                WITH samples AS (
                    SELECT ${bucket} AS bucket, ${wholeWindow ? 'NULL' : 'path'} AS path,
                        json_extract(properties, '$.metric') AS metric,
                        ${deployment} AS deploymentId,
                        json_extract(properties, '$.value') AS value
                    FROM analyticsEvents WHERE ${where}
                        AND json_type(properties, '$.value') IN ('integer', 'real')
                ), ranked AS (
                    SELECT *, ROW_NUMBER() OVER (vitals ORDER BY value) - 1 AS position,
                        COUNT(*) OVER vitals AS samples
                    FROM samples WHERE value >= 0 AND metric IN (${webVitalMetricSql})
                        AND (? IS NULL OR metric = ?)
                    WINDOW vitals AS (PARTITION BY bucket, metric, path, deploymentId)
                ), bounds AS (
                    SELECT bucket, metric, path, deploymentId, samples, (samples - 1) * 0.75 AS percentileRank,
                        MAX(CASE WHEN position = (samples - 1) * 3 / 4 THEN value END) AS lowerValue,
                        MAX(CASE WHEN position = ((samples - 1) * 3 + 3) / 4 THEN value END) AS upperValue
                    FROM ranked GROUP BY bucket, metric, path, deploymentId, samples
                ), candidates AS (
                    SELECT bucket AS at, metric, path, deploymentId, samples,
                        lowerValue + (upperValue - lowerValue) * (percentileRank - CAST(percentileRank AS INTEGER)) AS p75
                    FROM bounds ORDER BY ${order} LIMIT ? OFFSET ?
                )
                ${sizedCapturePage(['at', 'metric', 'path', 'deploymentId', 'samples', 'p75'], '?', order)}`,
            [...bucketParams, ...params, input.metric ?? null, input.metric ?? null,
                limit + 1, input.offset ?? 0, Math.min(limit, limits.maximumResultRows), limits.maximumResultBytes]);
            return { rows: rows.map(({ hasOlder, ...row }) => row), hasMore: Boolean(rows[0]?.hasOlder) };
        },
        async queryReferralChannels(input) {
            const { attribution } = input;
            if (attribution) {
                const { where, params } = selection(input);
                const keyPath = '$.' + ANALYTICS_PUBLICATION_CAMPAIGN_KEY;
                const source = `SELECT name, at AS observedAt, sourceOrder AS observedOrder, id AS observedId,
                    COALESCE(actorId, '') AS actor, utm_medium, ${referrerHostname} AS host,
                    CASE WHEN name = '${pageview}' AND json_type(properties, '${keyPath}') = 'text'
                        THEN json_extract(properties, '${keyPath}') ELSE '' END AS landingKey
                    FROM (SELECT *, ${referrerAddress} AS address FROM (
                        SELECT *, rowid AS sourceOrder, ${referrerAuthority} AS authority FROM analyticsEvents
                        WHERE ${where} AND (name = '${pageview}' OR name IN (SELECT value FROM json_each(?)))
                    ))`;
                const { postKeys, goalEvents } = attribution;
                const postWindows = resolveReferralPostWindows(input);
                const selectionParam = postWindows ?? postKeys;
                const rows = await database.query<ReferralAttributionRow>(referralAttributionSql(source,
                    "COUNT(DISTINCT NULLIF(actor, ''))", postWindows
                        // One join reads the windows once; a subquery would read them again for every event.
                        ? { timed: true, predicate: 'selectedSince <= landingAt', join: `LEFT JOIN (
                            SELECT json_extract(value, '$.postKey') AS selectedKey, MIN(json_extract(value, '$.since')) AS selectedSince
                            FROM json_each(?) GROUP BY selectedKey) AS selected ON selectedKey = attributedKey` }
                        : postKeys ? { predicate: 'attributedKey IN (SELECT value FROM json_each(?))' }
                            : discoveredReferralPostLimit(attribution)),
                [...params, JSON.stringify(goalEvents), ...(selectionParam ? [JSON.stringify(selectionParam)] : [])]);
                return projectReferralAttribution({ ...input, attribution }, rows);
            }
            const { where, params } = selection({ ...input, event: pageview });
            const rows = await database.query<ReferralChannelRow>(`
                WITH entries AS (
                    SELECT utm_medium, ${referrerAuthority} AS authority
                    FROM analyticsEvents WHERE ${where}
                ), hosts AS (
                    SELECT utm_medium, ${referrerAddress} AS address FROM entries
                ), classified AS (
                    SELECT ${referralChannelSql} AS channel FROM (
                        SELECT utm_medium, ${referrerHostname} AS host FROM hosts
                    )
                )
                SELECT channel, COUNT(*) AS entries FROM classified WHERE channel != '' GROUP BY channel`, params);
            return projectReferralChannels(rows);
        },
        queryBreakdown: breakdown,
        async queryRetention(input) {
            const { where, params } = selection(input);
            const { query, dayOffsets, lastDay } = retentionQuery(input, {
                actorDays: dayMs => `SELECT DISTINCT actorId AS actor, at / ${dayMs} AS day
                    FROM analyticsEvents WHERE ${where} AND actorId IS NOT NULL AND actorId != ''`,
                requestedOffset: 'dayOffset IN (SELECT value FROM json_each(?))',
                lastDay: '?',
            });
            const rows: RetentionRow[] = [];
            for (;;) {
                const page = await database.query<RetentionRow>(`${query} LIMIT ? OFFSET ?`,
                    [...params, lastDay, JSON.stringify(dayOffsets), limits.maximumResultRows, rows.length]);
                rows.push(...page);
                if (page.length < limits.maximumResultRows) break;
            }
            return projectRetention(rows, dayOffsets, lastDay);
        },
        queryVisits,
        async queryVersionComparison(input) {
            input.signal?.throwIfAborted();
            const cutoff = retainedSince(input.readAt);
            if (cutoff !== undefined) input = withRetentionGap(input, cutoff);
            const through = evidenceThrough(input);
            if (through <= input.enrollmentStartsAt) return projectVersionComparison(input, []);
            const { dialect, params } = versionDialect(input);
            const query = comparisonQuery(input, dialect);
            type CohortPageRow = Parameters<typeof query.project>[0][number] & { hasOlder: 0 | 1 };
            const order = 'at, version';
            const cohortParams = params.slice();
            const firstPage = 'flag' in input ? { ...query, source: 'grouped' } : withComparisonArrivals(input, dialect, query);
            const pageSql = (spec: typeof query, source: string) => `${spec.grouped}, candidates AS (
                SELECT * FROM ${source} WHERE (? IS NULL OR (at, version) > (?, ?))
                ORDER BY ${order} LIMIT ?
            ) ${sizedCapturePage(spec.fields, '?', order)}`;
            const firstPageSql = pageSql(firstPage, firstPage.source);
            const cohortPageSql = pageSql(query, 'grouped');
            const { cohorts, arrivals } = await database.transaction(async tx => {
                const cohorts: ReturnType<typeof query.project> = [];
                let arrivals: number[] = [];
                let cursor: CohortPageRow | undefined;
                for (;;) {
                    // The attribution window and transaction snapshot stay fixed across output pages.
                    const rows: readonly CohortPageRow[] = await tx.query<CohortPageRow>(cursor ? cohortPageSql : firstPageSql, [
                        ...(cursor ? cohortParams : params), cursor?.at ?? null, cursor?.at ?? null, cursor?.version ?? null,
                        limits.maximumResultRows + 1, limits.maximumResultRows, limits.maximumResultBytes,
                    ], { signal: input.signal });
                    if (!cursor && !('flag' in input)) arrivals = comparisonArrivals(rows, input);
                    cohorts.push(...query.project(rows));
                    if (!rows[0]?.hasOlder) return { cohorts, arrivals };
                    cursor = rows.at(-1)!;
                }
            }, { signal: input.signal });
            return projectVersionComparison(input, cohorts, arrivals);
        },
        async queryVersionBreakdown(input): ReturnType<AnalyticsStore['queryVersionBreakdown']> {
            input.signal?.throwIfAborted();
            const cutoff = retainedSince(input.readAt);
            if (versionEvidenceExpired(input, cutoff)) return { kind: 'breakdown', status: 'no-longer-kept' };
            const { dialect, params } = versionDialect(input, input.dimension);
            const spec = versionBreakdownQuery(input, dialect);
            type Row = Parameters<typeof spec.project>[0][number] & { assignedAll: number; hasOlder: 0 | 1 };
            const rows = await database.query<Row>(
                spec.sql + sizedCapturePage(spec.fields, '?', spec.order),
                [...params, input.limit, limits.maximumResultBytes], { signal: input.signal },
            );
            if (!input.offset && versionEvidenceExpired(input, cutoff, rows[0]?.assignedAll ?? 0)) {
                return { kind: 'breakdown', status: 'no-longer-kept' };
            }
            return { kind: 'breakdown', status: 'ready', hasMore: rows.length > input.limit || rows[0]?.hasOlder === 1,
                rows: spec.project(rows.slice(0, input.limit)) };
        },
        async queryVersionWay(input): ReturnType<AnalyticsStore['queryVersionWay']> {
            input.signal?.throwIfAborted();
            const cutoff = retainedSince(input.readAt);
            if (versionEvidenceExpired(input, cutoff)) return { kind: 'way', status: 'no-longer-kept' };
            const { dialect, params } = versionDialect(input);
            const spec = versionWayQuery(input, dialect);
            type Row = Parameters<typeof spec.project>[0][number];
            const rows = await database.query<Row>(spec.sql, params, { signal: input.signal });
            if (versionEvidenceExpired(input, cutoff, rows.reduce((total, row) => total + row.assigned, 0))) {
                return { kind: 'way', status: 'no-longer-kept' };
            }
            return { kind: 'way', status: 'ready', steps: spec.project(rows) };
        },
        async queryGoalRate(input) {
            input.signal?.throwIfAborted();
            const keepsDays = retentionDays ?? null;
            const cohort = goalRateCohort(input, retainedSince(input.readAt));
            if (!cohort) return { visitors: 0, reached: 0, keepsDays, range: null };
            const { range, observedUntil } = cohort;
            const { where, params } = selection({ partition: input.partition, since: range.since, until: observedUntil });
            const visitor = input.visitors && deploymentVersionVisitorAnalyticsFilterV1(input.visitors);
            const dimension = visitor ? ', ' + visitor[0] : '';
            const [counts] = await database.query<{ visitors: number; reached: number }>(`
                WITH events AS MATERIALIZED (
                    SELECT actorId, at, rowid, name, path, properties${dimension} FROM analyticsEvents
                    WHERE ${where} AND actorId IS NOT NULL AND name IN ('${pageview}', ?)
                ),
                origins AS (
                    SELECT actorId, at, rowid${dimension}, ROW_NUMBER() OVER (PARTITION BY actorId ORDER BY at, rowid) AS position
                    FROM events WHERE name = '${pageview}' AND at < ?
                ),
                goals AS MATERIALIZED (
                    SELECT actorId, at, rowid FROM events CROSS JOIN (SELECT json(?) AS rule)
                    WHERE ${matchesStep('rule')}
                )
                SELECT COUNT(*) AS visitors, COALESCE(SUM(EXISTS (
                    SELECT 1 FROM goals WHERE goals.actorId = origins.actorId AND (goals.at, goals.rowid) > (origins.at, origins.rowid)
                        AND goals.at - origins.at < ?
                )), 0) AS reached
                FROM origins WHERE position = 1${visitor ? ' AND origins.' + visitor[0] + ' = ?' : ''}`,
            [...params, input.goal.event, range.until, JSON.stringify(input.goal), input.withinMs, ...(visitor ? [visitor[1]] : [])]);
            input.signal?.throwIfAborted();
            return { ...counts!, keepsDays, range };
        },
        async queryFunnel(input) {
            if (input.steps.length === 0) return { steps: [], medianSecondsToConvert: null };
            const { where, params } = selection(input);
            // Earliest matching event at every step leaves the largest remaining suffix.
            // rowid breaks timestamp ties in ingestion order and prevents event reuse.
            const bucketMs = input.bucketMs;
            const bucket = bucketMs === undefined ? '0' : bucketExpression('at', bucketMs);
            const rollingWindowMs = input.rollingWindowDays === undefined ? undefined : input.rollingWindowDays * bucketMs!;
            const bucketParams = rollingWindowMs !== undefined || bucketMs === undefined ? [] : [bucketMs, bucketMs];
            const matchesParams = [JSON.stringify(input.steps), ...bucketParams, ...params];
            const buckets = rollingWindowMs === undefined ? '' : `
                windows(bucket) AS (
                    SELECT ? WHERE ? + ? <= ?
                    UNION ALL SELECT bucket + ? FROM windows WHERE bucket + ? + ? <= ?
                ),`;
            const progress = `
                WITH RECURSIVE
                steps AS (SELECT key AS step, value AS rule FROM json_each(?)),
                ${buckets}
                events AS MATERIALIZED (SELECT rowid, actorId, at, name, path, properties,
                    ${rollingWindowMs === undefined ? bucket : 'windows.bucket'} AS bucket FROM analyticsEvents
                    ${rollingWindowMs === undefined ? '' : 'JOIN windows ON at >= windows.bucket AND at < windows.bucket + ?'}
                    WHERE ${where} AND actorId IS NOT NULL AND name IN (SELECT rule ->> 'event' FROM steps)),
                matches AS MATERIALIZED (
                    SELECT events.*, step FROM events JOIN steps ON ${matchesStep('rule')}
                ),
                origins AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY actorId, bucket ORDER BY at, rowid) AS position
                    FROM matches WHERE step = 0),
                progress(actorId, bucket, step, at, rowid, elapsed, startedAt) AS (
                    SELECT actorId, bucket, 0, at, rowid, NULL, at FROM origins WHERE position = 1
                    UNION ALL
                    SELECT next.actorId, next.bucket, next.step, next.at, next.rowid, next.at - progress.at, progress.startedAt
                    FROM progress JOIN matches next ON next.actorId = progress.actorId AND next.bucket = progress.bucket
                    AND next.step = progress.step + 1
                    AND next.rowid = (
                        SELECT rowid FROM matches WHERE actorId = progress.actorId AND step = progress.step + 1
                        AND bucket = progress.bucket
                        AND (at, rowid) > (progress.at, progress.rowid) ORDER BY at, rowid LIMIT 1
                    )
                )`;
            if (bucketMs !== undefined) {
                const sql = `${progress}
                    SELECT bucket AS at,
                        SUM(CASE WHEN step = ? THEN 1 ELSE 0 END) * 1.0 / SUM(CASE WHEN step = 0 THEN 1 ELSE 0 END) AS conversionFromStart,
                        SUM(CASE WHEN step = 0 THEN 1 ELSE 0 END) AS sampleCount
                    FROM progress GROUP BY bucket ORDER BY bucket LIMIT ?`;
                const firstBucket = Math.ceil(input.since / bucketMs) * bucketMs;
                const conversionBuckets = await readTimeBucketPages({ ...input, bucketMs,
                    ...(rollingWindowMs === undefined ? {} : { since: firstBucket }) }, since => {
                    const bucketBindings = rollingWindowMs === undefined ? bucketParams
                        : [since, since, rollingWindowMs, input.until, bucketMs, bucketMs, rollingWindowMs, input.until, rollingWindowMs];
                    return database.query<{ at: number; conversionFromStart: number; sampleCount: number }>(sql, [
                        JSON.stringify(input.steps), ...bucketBindings, ...selection({ ...input, since }).params,
                        input.steps.length - 1, limits.maximumResultRows,
                    ]);
                });
                return { steps: [], medianSecondsToConvert: null, conversionBuckets };
            }
            const sql = `${progress},
                ranked AS (SELECT step, elapsed, COUNT(*) OVER (PARTITION BY step) AS actors,
                    ROW_NUMBER() OVER (PARTITION BY step ORDER BY elapsed) AS position FROM progress),
                converters AS (SELECT at - startedAt AS elapsed, COUNT(*) OVER () AS actors,
                    ROW_NUMBER() OVER (ORDER BY at - startedAt) AS position FROM progress
                    WHERE step = (SELECT MAX(step) FROM steps) AND step > 0),
                conversion AS (SELECT AVG(elapsed) / 1000.0 AS median FROM converters
                    WHERE position BETWEEN (actors + 1) / 2 AND (actors + 2) / 2)
                SELECT step, MAX(actors) AS actors, AVG(CASE WHEN position BETWEEN (actors + 1) / 2 AND (actors + 2) / 2
                    THEN elapsed END) / 1000.0 AS median,
                    CASE WHEN step = (SELECT MAX(step) FROM steps) THEN (SELECT median FROM conversion) END AS conversionMedian
                FROM ranked GROUP BY step ORDER BY step LIMIT ? OFFSET ?`;
            const queryParams = [...matchesParams, limits.maximumResultRows];
            type FunnelRow = { step: number; actors: number; median: number | null; conversionMedian: number | null };
            const byStep = new Map<number, FunnelRow>();
            for (let offset = 0; offset < input.steps.length; offset += limits.maximumResultRows) {
                const rows = await database.query<FunnelRow>(sql, [...queryParams, offset]);
                for (const row of rows) byStep.set(row.step, row);
                if (rows.length < limits.maximumResultRows) break;
            }
            const start = byStep.get(0)?.actors ?? 0;
            return { steps: input.steps.map(({ event }, index) => {
                const actors = byStep.get(index)?.actors ?? 0;
                const previous = byStep.get(index - 1)?.actors ?? 0;
                return { index, event, actors, conversionFromStart: start ? actors / start : 0,
                    dropoffFromPrevious: previous ? (previous - actors) / previous : 0,
                    medianSecondsFromPrevious: byStep.get(index)?.median ?? null };
            }), medianSecondsToConvert: byStep.get(input.steps.length - 1)?.conversionMedian ?? null };
        },
        async queryLive({ partition, until }) {
            const end = Math.ceil(until / minute) * minute;
            const since = Math.max(0, end - liveMinutes * minute);
            const window = { partition, since, until };
            const [buckets, { rows: activePages }, recentEvents] = await Promise.all([
                readTrendBuckets({ ...window, bucketMs: minute }, selection(window)),
                breakdown({ ...window, dimension: { kind: 'path' }, limit: liveActivePageLimit,
                    filters: [{ kind: 'event', operator: 'is', value: pageview }] }),
                database.query<{ id: string; at: number; name: string; path: string | null }>(`
                    SELECT id, at, name, path FROM analyticsEvents WHERE partition = ? AND at >= ? AND at < ?
                        AND ${productEventPredicate} AND name != '${webVitalEvent}'
                    ORDER BY at DESC, rowid DESC LIMIT 6`, [partition, since, until]),
            ]);
            const byTime = new Map(buckets.map(bucket => [bucket.at, bucket]));
            return { since, until, buckets: Array.from({ length: (end - since) / minute }, (_, index) => {
                const at = since + index * minute;
                return byTime.get(at) ?? { at, events: 0, uniqueActors: null };
            }), activePages, recentEvents: [...recentEvents] };
        },
        listCatalog,
        async lastSampleAt(partition) {
            const [row] = await database.query<{ at: number }>(`SELECT at FROM analyticsEvents WHERE partition = ? AND ${productEventPredicate} ORDER BY at DESC LIMIT 1`, [partition]);
            return row?.at ?? null;
        },
        async exportEvents(input) {
            const { partition, since, until, offset = 0 } = input;
            type Row = Omit<AnalyticsExportEvent, 'properties'> & { properties: string | null };
            let size = input.limit + 1;
            for (;;) {
                try {
                    const rows = await database.query<Row>(`SELECT ${fields.join(', ')}, properties FROM analyticsEvents
                        WHERE partition = ? AND at >= ? AND at < ? AND ${productEventPredicate} ORDER BY at, id LIMIT ? OFFSET ?`,
                    [partition, since, until, size, offset]);
                    const events = rows.slice(0, input.limit).map(({ properties, ...row }) => ({
                        ...row, ...(properties === null ? {} : { properties: JSON.parse(properties) as AnalyticsExportEvent['properties'] }),
                    }));
                    return projectAnalyticsExport(input, events, rows.length > input.limit || (size <= input.limit && rows.length === size));
                } catch (error) {
                    if (size === 1 || typeof error !== 'object' || error === null
                        || !('code' in error) || error.code !== 'daemon_database_result_too_large') throw error;
                    size = Math.floor(size / 2);
                }
            }
        },
        async deleteActor(partition, actorId) { return { deleted: await remove(partition, actorId) }; },
        async listPartitions(prefix) {
            const partitions: string[] = [];
            let after = '';
            for (;;) {
                const page = await database.query<{ partition: string }>(
                    'SELECT DISTINCT partition FROM analyticsEvents WHERE partition > ? AND partition GLOB ? ORDER BY partition LIMIT ?',
                    [after, `${prefix}*`, limits.maximumResultRows]);
                for (const { partition } of page) partitions.push(partition);
                if (page.length < limits.maximumResultRows) return partitions;
                after = page[page.length - 1]!.partition;
            }
        },
        async clear(partition) { await remove(partition); },
        // The lifetime of the invocation-bound database is owned by the daemon.
        async close() {},
    };

    async function remove(partition: string, actorId?: string) {
        const changed = await database.transaction(async tx => {
            async function deleteMatching(where: string, params: readonly DaemonDatabaseValue[]) {
                let total = 0;
                let changes: number;
                do {
                    ({ changes } = await tx.execute(`DELETE FROM analyticsEvents WHERE rowid IN
                        (SELECT rowid FROM analyticsEvents WHERE ${where} LIMIT ?)`, [...params, limits.maximumAffectedRows]));
                    total += changes;
                } while (changes === limits.maximumAffectedRows);
                return total;
            }
            if (actorId === undefined) return deleteMatching('partition = ?', [partition]);
            // Retain the actor's rows as the source of linkage until the anonymous rows are erased.
            const linked = await deleteMatching(`partition = ? AND EXISTS (
                SELECT 1 FROM json_each(analyticsEvents.versionContext) candidate
                WHERE (analyticsEvents.actorId IS NULL OR analyticsEvents.actorId = '' OR candidate.value -> 'anonymous' = 'true')
                    AND (candidate.value ->> 'kind', COALESCE(candidate.value ->> 'testId', candidate.value ->> 'key'),
                        candidate.value ->> 'visitorId') IN (
                    SELECT known.value ->> 'kind', COALESCE(known.value ->> 'testId', known.value ->> 'key'), known.value ->> 'visitorId'
                    FROM analyticsEvents AS identified, json_each(identified.versionContext) known
                    WHERE identified.partition = ? AND identified.actorId = ? AND known.value ->> 'visitorId' IS NOT NULL
                )
            )`, [partition, partition, actorId]);
            return linked + await deleteMatching('partition = ? AND actorId = ?', [partition, actorId]);
        });
        if (changed) publish(partition);
        return changed;
    }
}
