const DATAFORSEO_READS_UTF8_ENCODER = new TextEncoder();
import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { DATAFORSEO_ORIGIN, DATAFORSEO_PURPOSE, decodeDataForSeoResponse } from './provider.js';

type Services = PluginInvocationContext['services'];
type ReadContext = Readonly<{
    signal: AbortSignal;
    services: {
        http: Pick<Services['http'], 'request'>;
        connectedAccounts: Pick<Services['connectedAccounts'], 'materialize'>;
    };
}>;
type LivePath =
    | '/dataforseo_labs/google/keyword_overview/live'
    | '/dataforseo_labs/google/keyword_ideas/live'
    | '/dataforseo_labs/google/keywords_for_site/live'
    | '/dataforseo_labs/google/domain_intersection/live'
    | '/ai_optimization/llm_mentions/search_mentions/live'
    | '/serp/google/organic/live/advanced'
    | '/backlinks/summary/live'
    | '/backlinks/backlinks/live';

export function createDataForSeoClient(
    { services, signal }: ReadContext,
    { purpose = DATAFORSEO_PURPOSE, expectedAccount }: { purpose?: string; expectedAccount?: ConnectedAccountRef } = {},
) {
    let materialization: ReturnType<Services['connectedAccounts']['materialize']> | undefined;
    return async (path: LivePath, input: Readonly<Record<string, unknown>>) => {
        materialization ??= services.connectedAccounts.materialize(purpose, {
            kind: 'httpHeaders', origin: DATAFORSEO_ORIGIN, headerNames: ['authorization'],
        }, { signal, ...(expectedAccount ? { expectedAccount } : {}) });
        const credential = await materialization;
        signal.throwIfAborted();
        if (credential.kind !== 'httpHeaders' || !credential.headers.authorization) {
            throw new PluginError({ code: 'reconnect_required' });
        }
        let response: Awaited<ReturnType<Services['http']['request']>>;
        try {
            response = await services.http.request({
                method: 'POST', url: `${DATAFORSEO_ORIGIN}/v3${path}`, redirect: 'error',
                headers: { ...credential.headers, accept: 'application/json', 'content-type': 'application/json' },
                body: DATAFORSEO_READS_UTF8_ENCODER.encode(JSON.stringify([input])),
            }, { signal });
        } catch (error) {
            signal.throwIfAborted();
            if (isPluginError(error)) throw error;
            throw new PluginError({ code: 'provider_unavailable' });
        }
        return decodeDataForSeoResponse(response);
    };
}
export type Client = ReturnType<typeof createDataForSeoClient>;

export type Locale = { locationCode: number; languageCode: string };
export const locale = (input: Locale) => ({ location_code: input.locationCode, language_code: input.languageCode });
export type SafeParseResult<T> =
    | Readonly<{ success: true; data: T }>
    | Readonly<{ success: false; error: Error }>;

export type RowParser<T> = Readonly<{
    safeParse(value: unknown): SafeParseResult<T>;
}>;

function makeRowParser<T>(parse: (value: unknown) => T | null): RowParser<T> {
    return Object.freeze({
        safeParse(value: unknown): SafeParseResult<T> {
            const data = parse(value);
            return data === null
                ? { success: false, error: new Error('invalid_provider_response') }
                : { success: true, data };
        },
    });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isOptionalMetric(value: unknown): value is number | null | undefined {
    return value === undefined || value === null || isFiniteNumber(value);
}

export type KeywordRow = {
    keyword: string;
    keyword_info?: {
        search_volume?: number | null;
        cpc?: number | null;
        competition?: number | null;
    } | null;
    keyword_properties?: {
        keyword_difficulty?: number | null;
    } | null;
};

const items = makeRowParser<{ items?: unknown[] | null }>((value) => {
    if (!isPlainRecord(value)) return null;
    if (value.items !== undefined && value.items !== null && !Array.isArray(value.items)) return null;
    return { items: value.items as unknown[] | null | undefined };
});

export const keywordRow: RowParser<KeywordRow> = makeRowParser<KeywordRow>((value) => {
    if (!isPlainRecord(value) || typeof value.keyword !== 'string') return null;
    let keyword_info: KeywordRow['keyword_info'];
    if (value.keyword_info === null) {
        keyword_info = null;
    } else if (value.keyword_info !== undefined) {
        if (!isPlainRecord(value.keyword_info)) return null;
        const info = value.keyword_info;
        if (!isOptionalMetric(info.search_volume) || !isOptionalMetric(info.cpc) || !isOptionalMetric(info.competition)) return null;
        keyword_info = {
            search_volume: info.search_volume,
            cpc: info.cpc,
            competition: info.competition,
        };
    }
    let keyword_properties: KeywordRow['keyword_properties'];
    if (value.keyword_properties === null) {
        keyword_properties = null;
    } else if (value.keyword_properties !== undefined) {
        if (!isPlainRecord(value.keyword_properties)) return null;
        if (!isOptionalMetric(value.keyword_properties.keyword_difficulty)) return null;
        keyword_properties = { keyword_difficulty: value.keyword_properties.keyword_difficulty };
    }
    return { keyword: value.keyword, keyword_info, keyword_properties };
});

const serpItem = makeRowParser<{ type: 'organic'; rank_group: number; url: string; title: string }>((value) => {
    if (!isPlainRecord(value)) return null;
    if (value.type !== 'organic' || !isFiniteNumber(value.rank_group)
        || typeof value.url !== 'string' || typeof value.title !== 'string') return null;
    return { type: 'organic', rank_group: value.rank_group, url: value.url, title: value.title };
});

const backlinkSummary = makeRowParser<{ referring_domains: number; backlinks: number }>((value) => {
    if (!isPlainRecord(value) || !isFiniteNumber(value.referring_domains) || !isFiniteNumber(value.backlinks)) return null;
    return { referring_domains: value.referring_domains, backlinks: value.backlinks };
});

const backlinkRow = makeRowParser<{ url_from: string; url_to: string; rank: number }>((value) => {
    if (!isPlainRecord(value) || typeof value.url_from !== 'string'
        || typeof value.url_to !== 'string' || !isFiniteNumber(value.rank)) return null;
    return { url_from: value.url_from, url_to: value.url_to, rank: value.rank };
});

export function readRow<T>(schema: RowParser<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new PluginError({ code: 'invalid_provider_response' });
    return parsed.data;
}

export function readItems(result: unknown[]): unknown[] {
    return result.flatMap(value => readRow(items, value).items ?? []);
}

function keywordResults(result: unknown[]) {
    return { keywords: readItems(result).map(value => {
        const row = readRow(keywordRow, value);
        return {
            keyword: row.keyword,
            searchVolume: row.keyword_info?.search_volume ?? null,
            cpc: row.keyword_info?.cpc ?? null,
            competition: row.keyword_info?.competition ?? null,
            difficulty: row.keyword_properties?.keyword_difficulty ?? null,
        };
    }) };
}

export async function readKeywordMetrics(input: Locale & { keywords: readonly string[] }, request: Client) {
    return keywordResults(await request('/dataforseo_labs/google/keyword_overview/live', {
        keywords: input.keywords, ...locale(input),
    }));
}

export async function readIdeas(input: Locale & ({ seed: string } | { domain: string }) & { limit?: number }, request: Client) {
    const options = { ...locale(input), ...(input.limit === undefined ? {} : { limit: input.limit }) };
    return keywordResults(await ('seed' in input
        ? request('/dataforseo_labs/google/keyword_ideas/live', { keywords: [input.seed], ...options })
        : request('/dataforseo_labs/google/keywords_for_site/live', { target: input.domain, ...options })));
}

export async function readSerp(input: Locale & { keyword: string; limit: number }, request: Client) {
    // Paid and other SERP features can displace organic entries; depth is a provider limit.
    const result = await request('/serp/google/organic/live/advanced', {
        keyword: input.keyword, depth: input.limit, ...locale(input),
    });
    const organic = readItems(result).flatMap(value => {
        const row = serpItem.safeParse(value);
        return row.success ? [{ rank: row.data.rank_group, url: row.data.url, title: row.data.title }] : [];
    });
    return { results: organic.sort((a, b) => a.rank - b.rank).slice(0, input.limit) };
}

export async function readBacklinks(input: { target: string; limit?: number }, request: Client) {
    const [result] = await request('/backlinks/summary/live', { target: input.target });
    if (result === undefined) return { referringDomains: 0, backlinks: 0, topBacklinks: [] };
    const summary = readRow(backlinkSummary, result);
    const links = summary.backlinks === 0 ? [] : await request('/backlinks/backlinks/live', {
        target: input.target, order_by: ['rank,desc'], ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return {
        referringDomains: summary.referring_domains,
        backlinks: summary.backlinks,
        topBacklinks: readItems(links).map(value => {
            const entry = readRow(backlinkRow, value);
            return { sourceUrl: entry.url_from, targetUrl: entry.url_to, rank: entry.rank };
        }),
    };
}
