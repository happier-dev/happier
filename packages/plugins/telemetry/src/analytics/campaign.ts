export const ANALYTICS_CAMPAIGN_KEYS = [
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_content',
    'utm_term',
] as const;

export type AnalyticsCampaignKey = typeof ANALYTICS_CAMPAIGN_KEYS[number];

export const campaignKeys: ReadonlySet<string> = new Set<string>(ANALYTICS_CAMPAIGN_KEYS);

/** Keep public campaign labels only; exclude URL/email delimiters, bearer/JWT syntax, and opaque key shapes. */
export function sanitizeAnalyticsCampaignLabel(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length > 128) return undefined;
    const label = value.trim();
    if (!/^[\p{L}\p{M}\p{N} ._-]+$/u.test(label)
        || /\bbearer(?:[ ._-]|$)/iu.test(label)
        || /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\./u.test(label)
        || /(?:^|[ .])[A-Za-z0-9_-]{32,}(?=$|[ .])/u.test(label)) return undefined;
    return label;
}

export const campaignLabel = sanitizeAnalyticsCampaignLabel;
