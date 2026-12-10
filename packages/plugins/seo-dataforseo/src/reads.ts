const DATAFORSEO_READS_UTF8_ENCODER = new TextEncoder();
import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { z } from 'zod/v4-mini';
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
const items = z.object({ items: z.optional(z.nullable(z.array(z.unknown()))) });
const optionalMetric = z.optional(z.nullable(z.number()));
export const keywordRow = z.object({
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

export function readRow<T>(schema: z.ZodMiniType<T>, value: unknown): T {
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
