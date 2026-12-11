import { redirectSuggestionResult, seoRedirectSuggestionsRef } from '@happier-dev/seo-protocol/v1';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { keywordRow, locale, readItems, readRow, type Client, type KeywordRow, type Locale, type RowParser } from './reads.js';

function host(raw: string) {
    try {
        const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
        if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new Error();
        return url.hostname.replace(/^www\./, '');
    } catch { throw new PluginError({ code: 'invalid_domain' }); }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const keywordGapRow: RowParser<{ keyword_data: KeywordRow }> = Object.freeze({
    safeParse(value: unknown) {
        if (!isPlainRecord(value)) return { success: false as const, error: new Error('invalid_provider_response') };
        const parsed = keywordRow.safeParse(value.keyword_data);
        return parsed.success ? { success: true as const, data: { keyword_data: parsed.data } } : parsed;
    },
});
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

const backlink: RowParser<{ url_from: string; url_to: string; url_to_status_code: number | null }> = Object.freeze({
    safeParse(value: unknown) {
        if (!isPlainRecord(value) || typeof value.url_from !== 'string' || typeof value.url_to !== 'string'
            || (value.url_to_status_code !== null && (typeof value.url_to_status_code !== 'number' || !Number.isFinite(value.url_to_status_code)))) {
            return { success: false as const, error: new Error('invalid_provider_response') };
        }
        return { success: true as const, data: { url_from: value.url_from, url_to: value.url_to, url_to_status_code: value.url_to_status_code } };
    },
});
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

const mentionTotal: RowParser<{ total_count: number }> = Object.freeze({
    safeParse(value: unknown) {
        if (!isPlainRecord(value) || typeof value.total_count !== 'number'
            || !Number.isSafeInteger(value.total_count) || value.total_count < 0) {
            return { success: false as const, error: new Error('invalid_provider_response') };
        }
        return { success: true as const, data: { total_count: value.total_count } };
    },
});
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
