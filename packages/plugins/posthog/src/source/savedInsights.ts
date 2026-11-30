import type { HappierSeries } from '@happier-dev/plugin-ui/components';
import { fitActionResultPageV1 } from '@happier-dev/triage-sources/projection/actionResultSequence';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import type { PosthogSourceContext } from '../api/invocationClient.js';
import { resolvePosthogTeamRouteId, savedInsightsPath } from '../api/paths.js';
import { isForwardDirectoryContinuation, parsePosthogDirectoryPage } from '../api/types/directory.js';
import { readArray, readFiniteNumber, readObject, readSafeInteger, readString, readTimestampMs } from '../api/types/primitives.js';
import { MAX_POSTHOG_DIRECTORY_ROWS_PER_PAGE_V1 } from '../connect/configurationContract.js';
import { resolvePosthogAccountClient, toTriageSourceFailure } from './operations.js';
import {
    PosthogSavedInsightInputSchema, PosthogSavedInsightResultSchema,
    PosthogSavedInsightsInputSchema, PosthogSavedInsightsResultSchema,
} from './savedInsightsContract.js';

function unavailable(failure: TriageSourceFailureV1) {
    return { kind: 'unavailable' as const, failure };
}

function readIdentity(value: unknown) {
    const row = readObject(value);
    if (!row || row.deleted === true) return null;
    const id = readSafeInteger(row.id);
    const title = readString(row.name)?.trim() || readString(row.derived_name)?.trim();
    return id !== null && id > 0 && title ? { id, title } : null;
}

export async function listPosthogSavedInsights(
    value: unknown, context: PosthogSourceContext,
): Promise<ReturnType<typeof PosthogSavedInsightsResultSchema.parse>> {
    const input = PosthogSavedInsightsInputSchema.parse(value);
    const route = resolvePosthogTeamRouteId(input.teamPathId);
    if (!route.ok) return unavailable(toTriageSourceFailure({ kind: 'requestInvalid', at: 'teamPathId' }));
    const connection = await resolvePosthogAccountClient(context, input.binding, context.signal);
    if (!connection.ok) return unavailable(connection.failure);
    const path = savedInsightsPath(route.teamRouteId);
    const query = {
        saved: 'true', basic: 'true', insight: 'TRENDS',
        limit: String(MAX_POSTHOG_DIRECTORY_ROWS_PER_PAGE_V1), offset: String(input.offset ?? 0),
    };
    const read = await connection.client.requestJson({ method: 'GET', path, query },
        (body) => parsePosthogDirectoryPage(body, (row) => ({ identity: readIdentity(row) })), { signal: context.signal });
    if (!read.ok) return unavailable(toTriageSourceFailure(read.failure));
    const { rows, next, nextUnreadable } = read.value;
    const currentUrl = new URL(path, connection.origin);
    currentUrl.searchParams.set('offset', query.offset);
    const admittedNext = next === null ? null : connection.client.admitProviderUrl(next);
    if (nextUnreadable || (next !== null && (admittedNext === null
        || !isForwardDirectoryContinuation(currentUrl.href, admittedNext)))) {
        return unavailable(toTriageSourceFailure({ kind: 'malformedResponse', at: 'insights.next' }));
    }
    const nextOffset = admittedNext === null ? undefined : Number(new URL(admittedNext).searchParams.get('offset'));
    return fitActionResultPageV1(rows, nextOffset, (items, omitted, continuation) => ({
        kind: 'page' as const,
        rows: items.flatMap(({ identity }) => identity === null ? [] : [identity]),
        nextOffset: omitted > 0 ? (input.offset ?? 0) + items.length : continuation ?? null,
    })).result;
}

// Saved Trends retain the configured revenue currency and the property key.
const monetaryProperties: ReadonlySet<string> = new Set([
    'revenue', 'price', '$virt_revenue', '$virt_mrr',
    '$ai_input_cost_usd', '$ai_output_cost_usd', '$ai_total_cost_usd',
]);

function sumsOrAveragesMoney(value: unknown): boolean {
    const series = readObject(value);
    if (!series || (series.math !== 'sum' && series.math !== 'avg')) return false;
    const property = readString(series.math_property);
    if (!property) return false;
    const currency = readObject(series.math_property_revenue_currency);
    return Boolean(readString(currency?.property) || readString(currency?.static) || monetaryProperties.has(property));
}

function readTrend(value: unknown, insightId: number) {
    const item = readObject(value);
    const identity = readIdentity(value);
    if (!item || !identity || identity.id !== insightId) return null;
    const query = readObject(item.query);
    const source = query?.kind === 'InsightVizNode' ? readObject(query.source) : query;
    const rows = readArray(item.result);
    if (source?.kind !== 'TrendsQuery' || rows === null || rows.length === 0) return { kind: 'empty' as const };
    const asOf = readTimestampMs(item.last_refresh);
    if (asOf === null) return null;
    const series = [];
    for (const [index, value] of rows.entries()) {
        const row = readObject(value);
        const days = readArray(row?.days);
        const data = readArray(row?.data);
        if (!days || !data || days.length !== data.length) return null;
        const points = [];
        for (const [index, day] of days.entries()) {
            const x = readTimestampMs(day);
            const y = readFiniteNumber(data[index]);
            if (x === null || (y === null && data[index] !== null)) return null;
            points.push({ id: String(x), x, y });
        }
        const id = String(index);
        series.push({ id, label: readString(row?.label)?.trim() || id, points } satisfies HappierSeries);
    }
    const format = readObject(source.trendsFilter)?.aggregationAxisFormat;
    const sensitive = format === 'currency' || (readArray(source.series)?.some(sumsOrAveragesMoney) ?? false);
    const period = readObject(item.resolved_date_range);
    const start = readTimestampMs(period?.date_from);
    const end = readTimestampMs(period?.date_to);
    const window = start !== null && end !== null && start < end ? { start, end } : undefined;
    return { kind: 'ready' as const, ...identity, asOf, series, sensitive, ...(window ? { window } : {}) };
}

export async function readPosthogSavedInsight(
    value: unknown, context: PosthogSourceContext,
): Promise<ReturnType<typeof PosthogSavedInsightResultSchema.parse>> {
    const input = PosthogSavedInsightInputSchema.parse(value);
    const route = resolvePosthogTeamRouteId(input.teamPathId);
    if (!route.ok) return unavailable(toTriageSourceFailure({ kind: 'requestInvalid', at: 'teamPathId' }));
    const connection = await resolvePosthogAccountClient(context, input.binding, context.signal);
    if (!connection.ok) return unavailable(connection.failure);
    const read = await connection.client.requestJson({
        method: 'GET', path: savedInsightsPath(route.teamRouteId, input.insightId), query: { refresh: 'blocking' },
    }, (body) => readTrend(body, input.insightId), { signal: context.signal });
    return read.ok ? read.value : unavailable(toTriageSourceFailure(read.failure));
}
