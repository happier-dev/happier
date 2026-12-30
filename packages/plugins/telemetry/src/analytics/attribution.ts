import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';
import type { ReferralQuery } from './types.js';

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

export type ReferralAttributionRow = {
    kind: 'channel' | 'post'; channel: ReferralChannel | ''; postKey: string; event: string;
    entries: number; actors: number; lastEntryAt: number; morePosts?: number;
};

export function discoveredReferralPostLimit(attribution: NonNullable<ReferralQuery['attribution']>) {
    return { maximumPosts: TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels.maximumAttributionPosts(attribution.goalEvents) };
}

export function resolveReferralPostWindows({ attribution, since }: ReferralQuery) {
    return attribution?.postWindows?.map(post => ({ postKey: post.postKey, since: post.since ?? since }));
}

export function projectReferralAttribution(input: ReferralQuery & { attribution: NonNullable<ReferralQuery['attribution']> },
    rows: readonly ReferralAttributionRow[]): ReturnType<typeof result.parse> {
    const channelRows: ReferralChannelRow[] = [];
    const byPost = new Map<string, Map<string, ReferralAttributionRow>>();
    let observedEntries = 0;
    let lastEntryAt: number | undefined;
    let hasMorePosts = false;
    for (const row of rows) {
        if (row.kind === 'channel') {
            observedEntries += row.entries;
            lastEntryAt = Math.max(lastEntryAt ?? row.lastEntryAt, row.lastEntryAt);
            if (row.channel) channelRows.push({ channel: row.channel, entries: row.entries });
        } else {
            hasMorePosts ||= Boolean(row.morePosts);
            const events = byPost.get(row.postKey) ?? new Map();
            events.set(row.event, row);
            byPost.set(row.postKey, events);
        }
    }
    const goalEvents = [...new Set(input.attribution.goalEvents)];
    const { postWindows, postKeys: requestedKeys } = input.attribution;
    const postKeys = postWindows?.map(window => window.postKey)
        ?? (requestedKeys ? [...new Set(requestedKeys)] : [...byPost.keys()].sort());
    return { ...projectReferralChannels(channelRows), attribution: {
        since: input.since, until: input.until, observedEntries,
        ...(lastEntryAt === undefined ? {} : { lastEntryAt }),
        ...(hasMorePosts ? { hasMorePosts: true as const } : {}),
        posts: postKeys.map(postKey => {
            const events = byPost.get(postKey);
            return { postKey, siteClicks: events?.get(pageview)?.entries ?? 0, cohortLandings: events?.get(pageview)?.actors ?? 0,
                goals: goalEvents.map(event => ({ event, count: events?.get(event)?.entries ?? 0 })) };
        }),
    } };
}

export function referralAttributionSql(source: string, distinctActors: string,
    selection: { predicate: string; timed?: true; join?: string } | { maximumPosts: number }) {
    // Every tagged landing starts a new attribution segment for its consented actor. An
    // unselected post still starts a segment, so an earlier selected post cannot claim its goals.
    const selectedPost = 'predicate' in selection ? selection.predicate : "attributedKey != ''";
    const groups = `WITH normalized AS (${source}), numbered AS (
        SELECT *, SUM(CASE WHEN name = '${pageview}' AND landingKey != '' THEN 1 ELSE 0 END) OVER (
            PARTITION BY actor ORDER BY observedAt, observedOrder, observedId ROWS UNBOUNDED PRECEDING
        ) AS segment FROM normalized
    ), attributed AS (
        SELECT *, CASE WHEN name = '${pageview}' THEN landingKey WHEN actor != '' THEN
            MAX(landingKey) OVER (PARTITION BY actor, segment) ELSE '' END AS attributedKey${'timed' in selection ? `,
            MAX(CASE WHEN name = '${pageview}' AND landingKey != '' THEN observedAt END)
                OVER (PARTITION BY actor, segment) AS landingAt` : ''}
        FROM numbered
    ), observations AS (
        SELECT kind, CASE WHEN kind = 'channel' THEN ${referralChannelSql} ELSE '' END AS channel,
            CASE WHEN kind = 'post' THEN attributedKey ELSE '' END AS postKey, name AS event, actor, observedAt
        FROM attributed CROSS JOIN (SELECT 'channel' AS kind UNION ALL SELECT 'post' AS kind) AS projection
        ${('join' in selection && selection.join) || ''}
        WHERE (kind = 'channel' AND name = '${pageview}') OR (kind = 'post' AND (${selectedPost}))
    ), grouped AS (
        SELECT kind, channel, postKey, event, COUNT(*) AS entries, ${distinctActors} AS actors,
            MAX(observedAt) AS lastEntryAt
        FROM observations GROUP BY kind, channel, postKey, event
    )`;
    if ('predicate' in selection) return `${groups} SELECT * FROM grouped`;

    // Keep every selected goal row for a post. The existing result budget limits complete groups.
    const { maximumPosts } = selection;
    return `${groups}, ranked AS (
        SELECT *, DENSE_RANK() OVER (PARTITION BY kind ORDER BY postKey) AS postRank FROM grouped
    ), bounded AS (
        SELECT *, MAX(postRank) OVER (PARTITION BY kind) > ${maximumPosts} AS morePosts FROM ranked
    )
    SELECT kind, channel, postKey, event, entries, actors, lastEntryAt, morePosts FROM bounded
    WHERE kind = 'channel' OR postRank <= ${maximumPosts}`;
}

export function referrerHost(referrer: string | null | undefined): string | null {
    if (!referrer) return null;
    // Current SDKs send a bare hostname. Older and direct callers can still send a URL.
    const bareHost = /^(?:[\p{L}\p{N}_.-]+|\[[a-f\d:.]+\])$/iu.test(referrer);
    try {
        const url = new URL(bareHost ? `https://${referrer}` : referrer);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname.replace(/\.$/u, '') || null : null;
    } catch { return null; }
}
