import { PluginError } from '@happier-dev/plugin-sdk';
import { previousGrowthGscWindow, type GrowthGscWindow } from '@happier-dev/plugin-sdk/protocol';
import { keywordCannibalizationEvidence, normalizePhrase } from './keywords.js';

type Metrics = { clicks: number; impressions: number; position: number | null };
type Period = { startDate: string; endDate: string };
export type KeywordTracking = {
    periods: { current: Period | null; prior: Period | null };
    terms: Array<{
        keyword: string;
        coverage: 'comparable' | 'omitted' | 'pending' | 'unsupported';
        current: Metrics | null;
        prior: Metrics | null;
        delta: Metrics | null;
        competingPages: number;
    }>;
    cannibalization: { status: 'observed' | 'unavailable'; findings: Array<{ keyword: string; urls: string[] }> };
};

type Row = Metrics & { dimension: string; key: string; windowStart: string | null; windowEnd: string | null };
export const matchesGscWindow = (row: Pick<Row, 'windowStart' | 'windowEnd'>, window: GrowthGscWindow) =>
    row.windowStart === window.windowStart && row.windowEnd === window.windowEnd;
const projectPeriod = (window: GrowthGscWindow | null) => window && {
    startDate: window.windowStart, endDate: window.windowEnd,
};

export function projectKeywordTracking(
    terms: readonly string[], source: 'gsc' | 'bing', current: GrowthGscWindow | null, dimensions: readonly Row[],
): KeywordTracking {
    const prior = source === 'gsc' && current ? previousGrowthGscWindow(current) : null;
    const currentQueries = new Map<string, Metrics>();
    const priorQueries = new Map<string, Metrics>();
    const joint: Array<{ keyword: string; url: string; impressions: number }> = [];
    const tracked = new Set(terms.map(normalizePhrase));
    if (current) for (const row of dimensions) {
        if (row.dimension === 'query') {
            const key = normalizePhrase(row.key);
            if (!tracked.has(key)) continue;
            const value = { impressions: row.impressions, clicks: row.clicks, position: row.position };
            if (matchesGscWindow(row, current)) currentQueries.set(key, value);
            if (prior && matchesGscWindow(row, prior)) priorQueries.set(key, value);
        }
        if (source !== 'gsc' || row.dimension !== 'query_page' || !matchesGscWindow(row, current)) continue;
        let key: unknown;
        try {
            key = JSON.parse(row.key);
        } catch {
            throw new PluginError({ code: 'seo_history_row_invalid' });
        }
        if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== 'string' || typeof key[1] !== 'string') {
            throw new PluginError({ code: 'seo_history_row_invalid' });
        }
        joint.push({ keyword: key[0], url: key[1], impressions: row.impressions });
    }
    const findings = keywordCannibalizationEvidence(joint, tracked);
    const competing = new Map(findings.map(({ keyword, urls }) => [keyword, urls.length]));
    return {
        periods: { current: projectPeriod(current), prior: projectPeriod(prior) },
        terms: [...new Set(terms)].map(keyword => {
            const normalizedKeyword = normalizePhrase(keyword);
            const current = currentQueries.get(normalizedKeyword) ?? null;
            const previous = priorQueries.get(normalizedKeyword) ?? null;
            const delta = current && previous ? { clicks: current.clicks - previous.clicks,
                impressions: current.impressions - previous.impressions,
                position: current.position === null || previous.position === null ? null : current.position - previous.position } : null;
            return { keyword, current, prior: previous, delta, competingPages: competing.get(normalizedKeyword) ?? 0,
                coverage: delta ? 'comparable' : source === 'bing' ? 'unsupported' : prior ? 'omitted' : 'pending' };
        }),
        cannibalization: {
            status: joint.length ? 'observed' : 'unavailable',
            findings,
        },
    };
}
