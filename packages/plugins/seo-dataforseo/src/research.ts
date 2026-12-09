import { redirectSuggestionResult, seoRedirectSuggestionsRef } from '@happier-dev/plugins-seo/checks';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { z } from 'zod/v4-mini';
import { keywordRow, locale, readItems, readRow, type Client, type Locale } from './reads.js';

function host(raw: string) {
    try {
        const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
        if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new Error();
        return url.hostname.replace(/^www\./, '');
    } catch { throw new PluginError({ code: 'invalid_domain' }); }
}

const keywordGapRow = z.object({ keyword_data: keywordRow });
const MAX_MENTION_QUERY_CONCURRENCY = 6;

export async function keywordGap(input: Locale & { domain: string; comparisonDomain: string; limit?: number }, request: Client) {
    const target1 = host(input.comparisonDomain);
    const target2 = host(input.domain);
    if (target1 === target2) throw new PluginError({ code: 'invalid_domain_comparison' });
    const data = await request('/dataforseo_labs/google/domain_intersection/live', {
        target1, target2, intersections: false, item_types: ['organic'], ...locale(input),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    return { keywords: readItems(data).map(item => {
        const { keyword_data: row } = readRow(keywordGapRow, item);
        return { keyword: row.keyword, searchVolume: row.keyword_info?.search_volume ?? null,
            cpc: row.keyword_info?.cpc ?? null, competition: row.keyword_info?.competition ?? null,
            difficulty: row.keyword_properties?.keyword_difficulty ?? null };
    }) };
}

const backlink = z.object({ url_from: z.string(), url_to: z.string(), url_to_status_code: z.nullable(z.number()) });
export async function brokenBacklinks(input: { target: string; limit?: number; siteId?: string }, request: Client,
    context: Pick<PluginAccountActionContext, 'services' | 'signal'>,
) {
    const target = host(input.target);
    const data = await request('/backlinks/backlinks/live', {
        target, filters: [['url_to_status_code', 'in', [404, 410]]], order_by: ['rank,desc'],
        ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
    const groups = new Map<string, Set<string>>();
    for (const value of readItems(data)) {
        const link = readRow(backlink, value);
        if ((link.url_to_status_code !== 404 && link.url_to_status_code !== 410) || host(link.url_to) !== target) continue;
        const sources = groups.get(link.url_to) ?? new Set<string>();
        sources.add(link.url_from);
        groups.set(link.url_to, sources);
    }
    const suggestions = new Map<string, string | null>();
    let evidenceCode: string | null = null;
    if (input.siteId && groups.size) {
        try {
            const result = await context.services.actions.execute(seoRedirectSuggestionsRef,
                { siteId: input.siteId, urls: [...groups.keys()] }, { signal: context.signal, machineAvailability: 'current' });
            for (const { source, destination } of redirectSuggestionResult.parse(result).suggestions) {
                suggestions.set(source, destination);
            }
        } catch (error) {
            context.signal.throwIfAborted();
            evidenceCode = isPluginError(error) ? error.code : 'crawl_evidence_unavailable';
        }
    }
    return { redirectEvidenceError: evidenceCode, redirects: [...groups].map(([source, urls]) => ({
        source, destination: suggestions.get(source) ?? null, statusCode: 301, referringUrls: [...urls],
    })) };
}

const mentionTotal = z.object({ total_count: z.int().check(z.minimum(0)) });
type MentionRun = { query: string; mentions: number; status: 'measured' } | { query: string; status: 'failed'; code: string };

export async function measureMentions(input: Locale & { domain: string; queries: readonly string[]; platform: string },
    request: Client, signal: AbortSignal) {
    const domain = host(input.domain);
    const localeParams = locale(input);
    const runs = new Array<MentionRun>(input.queries.length);
    const concurrency = Math.min(MAX_MENTION_QUERY_CONCURRENCY, Math.max(1, input.queries.length));
    let nextIndex = 0;
    let fatalError: unknown = undefined;
    let hasFatalError = false;

    async function worker() {
        while (!hasFatalError) {
            signal.throwIfAborted();
            const index = nextIndex++;
            if (index >= input.queries.length) return;
            const query = input.queries[index]!;
            try {
                const data = await request('/ai_optimization/llm_mentions/search_mentions/live', {
                    target: [{ domain }, { keyword: query, search_scope: ['question'] }], ...localeParams, platform: input.platform, limit: 1,
                });
                if (!data.length) throw new PluginError({ code: 'invalid_provider_response' });
                const mentions = data.reduce<number>((sum, value) => sum + readRow(mentionTotal, value).total_count, 0);
                runs[index] = { query, mentions, status: 'measured' };
            } catch (error) {
                signal.throwIfAborted();
                if (!isPluginError(error) || !['provider_unavailable', 'rate_limited', 'invalid_provider_response'].includes(error.code)) {
                    if (!hasFatalError) {
                        hasFatalError = true;
                        fatalError = error;
                    }
                    throw error;
                }
                runs[index] = { query, status: 'failed', code: error.code };
            }
        }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (hasFatalError) throw fatalError;

    let successfulRuns = 0;
    let runsWithMentions = 0;
    let min = Infinity;
    let max = -Infinity;
    for (const run of runs) {
        if (run.status !== 'measured') continue;
        successfulRuns++;
        if (run.mentions > 0) runsWithMentions++;
        if (run.mentions < min) min = run.mentions;
        if (run.mentions > max) max = run.mentions;
    }
    return { domain, platform: input.platform, locationCode: input.locationCode, languageCode: input.languageCode, runs, successfulRuns,
        mentionRate: successfulRuns ? runsWithMentions / successfulRuns : null, range: successfulRuns ? { min, max } : null };
}
