import { dataForSeoDomain, dataForSeoMarketNames, redirectSuggestionResult, seoRedirectSuggestionsRef } from '@happier-dev/seo-protocol/v1';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { createPlainValidator, isFiniteNumber, isObjectRecord, parseSafeIntegerInRange } from '@happier-dev/plugin-sdk/validation';
import { keywordRow, locale, readItems, readRow, type Client, type KeywordRow, type Locale, type RowParser } from './reads.js';

function host(raw: string) {
    const domain = dataForSeoDomain(raw);
    if (!domain) throw new PluginError({ code: 'invalid_domain' });
    return domain;
}

const keywordGapRow: RowParser<{ keyword_data: KeywordRow }> = createPlainValidator((value) => {
    if (!isObjectRecord(value)) return null;
    const parsed = keywordRow.safeParse(value.keyword_data);
    return parsed.success ? { keyword_data: parsed.data } : null;
}, 'invalid_provider_response');
const MAX_RESEARCH_QUERY_CONCURRENCY = 6;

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

const backlink: RowParser<{ url_from: string; url_to: string; url_to_status_code: number | null }> = createPlainValidator((value) => {
    if (!isObjectRecord(value) || typeof value.url_from !== 'string' || typeof value.url_to !== 'string'
        || (value.url_to_status_code !== null && !isFiniteNumber(value.url_to_status_code))) {
        return null;
    }
    return { url_from: value.url_from, url_to: value.url_to, url_to_status_code: value.url_to_status_code };
}, 'invalid_provider_response');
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
        source, destination: suggestions.get(source) ?? null, statusCode: 301 as const, referringUrls: [...urls],
    })) };
}

const mentionTotal: RowParser<{ total_count: number }> = createPlainValidator((value) => {
    if (!isObjectRecord(value)) return null;
    const total = parseSafeIntegerInRange(value.total_count, 0, Number.MAX_SAFE_INTEGER);
    return total === null ? null : { total_count: total };
}, 'invalid_provider_response');
/** Why a query was not measured, for the people who read the saved document. The result keeps the exact code. */
const FAILURE_WORDS: Readonly<Record<string, string>> = {
    provider_unavailable: 'DataForSEO could not be reached',
    rate_limited: 'DataForSEO had too many requests at that moment',
    invalid_provider_response: 'DataForSEO sent an answer that could not be read',
    insufficient_balance: 'the DataForSEO account had no credits left',
};
export const notMeasured = (code: string) => 'not measured: ' + (FAILURE_WORDS[code] ?? 'DataForSEO refused the request');

/** "Dec 29, 2026, 2:01 AM UTC" and the market in words, as a saved document says them. Its language is English. */
export const documentTime = (at: number) => new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
}).format(at);
export function documentMarket(locationCode: number, languageCode: string) {
    const { country, language } = dataForSeoMarketNames(locationCode, languageCode, 'en-US');
    return researchMarkdown(`${country ?? `Location code ${locationCode}`} · ${language ?? languageCode}`);
}

type FailedObservation = { query: string; status: 'failed'; code: string };

export async function measureQueries<T extends { query: string; status: 'measured' | 'shown' | 'not_shown' }>(
    queries: readonly string[],
    measure: (query: string) => Promise<T>,
    signal: AbortSignal,
): Promise<(T | FailedObservation)[]> {
    const runs = new Array<T | FailedObservation>(queries.length);
    const concurrency = Math.min(MAX_RESEARCH_QUERY_CONCURRENCY, Math.max(1, queries.length));
    let nextIndex = 0;
    // An error every further question would meet too, such as no credit left: nothing more is asked.
    let stop: { error: unknown } | undefined;

    async function worker() {
        while (!stop) {
            signal.throwIfAborted();
            const index = nextIndex++;
            if (index >= queries.length) return;
            const query = queries[index]!;
            try {
                runs[index] = await measure(query);
            } catch (error) {
                signal.throwIfAborted();
                if (!isPluginError(error) || !['provider_unavailable', 'rate_limited', 'invalid_provider_response'].includes(error.code)) {
                    stop ??= { error };
                    return;
                }
                runs[index] = { query, status: 'failed', code: error.code };
            }
        }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (stop) {
        // Answers already paid for are kept; the other questions name why they weren't measured.
        const { error } = stop;
        if (!runs.some(run => run && run.status !== 'failed')) throw error;
        const code = isPluginError(error) ? error.code : 'provider_unavailable';
        queries.forEach((query, index) => { runs[index] ??= { query, status: 'failed', code }; });
    }

    return runs;
}

export async function measureMentions(input: Locale & { domain: string; queries: readonly string[]; platform: string },
    request: Client, signal: AbortSignal) {
    const domain = host(input.domain);
    const localeParams = locale(input);
    const runs = await measureQueries(input.queries, async query => {
        const data = await request('/ai_optimization/llm_mentions/search_mentions/live', {
            target: [{ domain }, { keyword: query, search_scope: ['question'] }], ...localeParams, platform: input.platform, limit: 1,
        });
        if (!data.length) throw new PluginError({ code: 'invalid_provider_response' });
        const mentions = data.reduce<number>((sum, value) => sum + readRow(mentionTotal, value).total_count, 0);
        return { query, mentions, status: 'measured' as const };
    }, signal);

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

export const researchMarkdown = (value: string) => value.replace(/[\r\n]/g, ' ').replace(/[\\*_[\]()#<>&|]/g, '\\$&');

/** The lookup is paid for before this runs, so a refused save is reported beside the result. */
export async function saveMentions(result: Awaited<ReturnType<typeof measureMentions>>,
    { services, signal, invokedAtMs }: Pick<PluginAccountActionContext, 'services' | 'signal' | 'invokedAtMs'>) {
    const { domain, platform, locationCode, languageCode, runs, successfulRuns, mentionRate } = result;
    const body = `# AI mentions · ${researchMarkdown(domain)}

Measured ${documentTime(invokedAtMs)} on ${platform === 'google' ? 'Google' : 'ChatGPT'} · ${documentMarket(locationCode, languageCode)}
Period covered: point-in-time snapshot at ${documentTime(invokedAtMs)}.
Source: DataForSEO AI Optimization LLM Mentions Search Mentions.

${mentionRate === null ? 'No question could be measured.'
        : `${researchMarkdown(domain)} was mentioned for ${Math.round(mentionRate * successfulRuns)} of ${successfulRuns} measured questions (${Math.round(mentionRate * 100)}%).`}

${runs.map(run => `- ${researchMarkdown(run.query)}: ${run.status === 'measured' ? `${run.mentions} mentions` : notMeasured(run.code)}`).join('\n')}
`;
    return saveResearchArtifact({ kind: 'markdown', title: `AI mentions · ${domain}` }, body, { services, signal });
}

export async function saveResearchArtifact(
    header: { kind: string; title: string },
    body: string,
    { services, signal }: Pick<PluginAccountActionContext, 'services' | 'signal'>,
) {
    try {
        return await services.actions.execute('artifact.create', { header, body }, { signal });
    } catch (error) {
        return { error: isPluginError(error) ? error.code : 'artifact_not_saved' };
    }
}
