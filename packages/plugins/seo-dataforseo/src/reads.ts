import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { z } from 'zod/v4-mini';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { Finding } from '@happier-dev/plugins-seo/checks';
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
    | '/dataforseo_labs/google/ranked_keywords/live'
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
                body: new TextEncoder().encode(JSON.stringify([input])),
            }, { signal });
        } catch (error) {
            signal.throwIfAborted();
            if (isPluginError(error)) throw error;
            throw new PluginError({ code: 'provider_unavailable' });
        }
        return decodeDataForSeoResponse(response);
    };
}
type Client = ReturnType<typeof createDataForSeoClient>;

type Locale = { locationCode: number; languageCode: string };
const locale = (input: Locale) => ({ location_code: input.locationCode, language_code: input.languageCode });
const items = z.object({ items: z.optional(z.nullable(z.array(z.unknown()))) });
const optionalMetric = z.optional(z.nullable(z.number()));
const keywordRow = z.object({
    keyword: z.string(),
    keyword_info: z.optional(z.nullable(z.object({
        search_volume: optionalMetric, cpc: optionalMetric, competition: optionalMetric,
    }))),
    keyword_properties: z.optional(z.nullable(z.object({ keyword_difficulty: optionalMetric }))),
});
const serpItem = z.object({
    type: z.literal('organic'), rank_group: z.number(), url: z.string(), title: z.string(),
});
const backlinkSummary = z.object({ referring_domains: z.number(), backlinks: z.number() });
const backlinkRow = z.object({ url_from: z.string(), url_to: z.string(), rank: z.number() });

function readRow<T>(schema: z.ZodMiniType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new PluginError({ code: 'invalid_provider_response' });
    return parsed.data;
}

function readItems(result: unknown[]): unknown[] {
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

const rankedKeyword = z.object({
    keyword_data: z.object({
        keyword: z.string(), location_code: z.number(), language_code: z.string(),
        keyword_info: z.optional(z.nullable(z.object({ search_volume: optionalMetric }))),
    }),
    ranked_serp_element: z.object({ serp_item: z.object({ type: z.literal('organic'), url: z.string() }) }),
});

export async function readRankingFindings(baseUrl: string, request: Client): Promise<{ findings: Finding[] }> {
    const target = new URL(baseUrl).hostname.replace(/^www\./u, '');
    const result = await request('/dataforseo_labs/google/ranked_keywords/live', { target, item_types: ['organic'] });
    const rankings = new Map<string, {
        keyword: string; location: number; language: string; urls: Set<string>; volume: number | null;
    }>();
    for (const value of readItems(result)) {
        const { keyword_data: data, ranked_serp_element: { serp_item: { url } } } = readRow(rankedKeyword, value);
        const key = JSON.stringify([data.keyword, data.location_code, data.language_code]);
        const rank = rankings.get(key) ?? {
            keyword: data.keyword, location: data.location_code, language: data.language_code, volume: null, urls: new Set<string>(),
        };
        rank.urls.add(url);
        rank.volume ??= data.keyword_info?.search_volume ?? null;
        rankings.set(key, rank);
    }
    const findings: Finding[] = [];
    for (const { keyword, location, language, urls, volume } of rankings.values()) {
        const query = `“${keyword}” (${language}, location ${location})`;
        const volumeMessage = volume === null ? '' : `Reported monthly search volume: ${volume}.`;
        if (urls.size > 1) {
            findings.push({ code: 'dataforseo_keyword_cannibalization', kind: 'review', severity: 'Warning',
                message: [`Multiple pages rank for ${query}.`, volumeMessage].filter(Boolean).join(' '), urls: [...urls] });
        } else if (volume !== null) {
            findings.push({ code: 'dataforseo_keyword_volume', kind: 'review', severity: 'Info',
                message: `${query}. ${volumeMessage}`, urls: [...urls] });
        }
    }
    return { findings };
}
