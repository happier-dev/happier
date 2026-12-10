import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';

export const pageview = '$pageview';

const { channels, result } = TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels;
type ReferralChannel = typeof channels[number];
export type ReferralChannelRow = ReturnType<typeof result.parse>['rows'][number];

// Keep the classification policy in the reader so edits also affect retained entries.
const channelHosts = {
    organic_search: ['google.com', 'google.co.uk', 'google.ca', 'google.de', 'google.fr', 'google.com.au', 'bing.com',
        'search.yahoo.com', 'duckduckgo.com', 'search.brave.com', 'baidu.com', 'yandex.com', 'ecosia.org'],
    ai_referrals: ['chatgpt.com', 'perplexity.ai', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com'],
    social_referrals: ['x.com', 't.co', 'twitter.com', 'linkedin.com', 'bsky.app', 'instagram.com', 'facebook.com',
        'threads.net', 'mastodon.social', 'mastodon.online', 'dev.to'],
} satisfies Record<ReferralChannel, readonly string[]>;
export function projectReferralChannels(rows: readonly ReferralChannelRow[]) {
    const counts = new Map(rows.map(row => [row.channel, row.entries]));
    return { rows: channels.flatMap(channel => {
        const entries = counts.get(channel);
        return entries ? [{ channel, entries }] : [];
    }) };
}

function matchesHosts(channel: ReferralChannel) {
    return channelHosts[channel].map(host => `(host = '${host}' OR host LIKE '%.${host}')`).join(' OR ');
}

// One channel per entry. Specific hosts and explicit campaign tags take precedence over general search.
export const referralChannelSql = `CASE
    WHEN lower(trim(utm_medium)) = 'social' OR ${matchesHosts('social_referrals')} THEN 'social_referrals'
    WHEN ${matchesHosts('ai_referrals')} THEN 'ai_referrals'
    WHEN ${matchesHosts('organic_search')} THEN 'organic_search'
    ELSE '' END`;

export function referrerHost(referrer: string | null | undefined): string | null {
    if (!referrer) return null;
    // Current SDKs send a bare hostname. Older and direct callers can still send a URL.
    const bareHost = /^(?:[\p{L}\p{N}_.-]+|\[[a-f\d:.]+\])$/iu.test(referrer);
    try {
        const url = new URL(bareHost ? `https://${referrer}` : referrer);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname.replace(/\.$/u, '') || null : null;
    } catch { return null; }
}
