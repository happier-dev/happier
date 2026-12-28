import { ANALYTICS_PUBLICATION_CAMPAIGN_KEY } from '@happier-dev/analytics/attribution';

export type GrowthLinkTracking = { site: string; network: string; publicToken: string };

export function tagGrowthLinks(copy: string, { site, network, publicToken }: GrowthLinkTracking) {
    const target = URL.parse(site);
    if (!target || !['https:', 'http:'].includes(target.protocol) || target.username || target.password) return copy;
    const root = target.pathname.replace(/\/$/u, '');
    const candidates = /https?:\/\/[^\s<>"'`]+/gu;
    let tagged = '';
    let end = 0;
    for (let match = candidates.exec(copy); match; match = candidates.exec(copy)) {
        const [raw] = match;
        const link = raw.slice(0, linkEnd(raw)).replace(/[.,!?;:]+$/u, '');
        candidates.lastIndex = match.index + link.length;
        const url = URL.parse(link);
        if (!url || url.origin !== target.origin || url.username || url.password ||
            (url.pathname !== root && !url.pathname.startsWith(root + '/'))) continue;
        for (const [name, value] of Object.entries({ utm_source: network, utm_medium: 'social' })) {
            if (!url.searchParams.has(name)) url.searchParams.set(name, value);
        }
        url.searchParams.set(ANALYTICS_PUBLICATION_CAMPAIGN_KEY, publicToken);
        tagged += copy.slice(end, match.index) + url.href;
        end = candidates.lastIndex;
    }
    return tagged + copy.slice(end);
}

// Keep balanced brackets in the URL and leave surrounding prose untouched.
function linkEnd(raw: string): number {
    const open: { index: number; close: string }[] = [];
    for (let index = 0; index < raw.length; index += 1) {
        const char = raw[index];
        if (char === '(' || char === '[') open.push({ index, close: char === '(' ? ')' : ']' });
        else if (char === ')' || char === ']') {
            if (open.at(-1)?.close !== char) return open[0]?.index ?? index;
            open.pop();
        }
    }
    return open[0]?.index ?? raw.length;
}

/** Whether published copy carries this publication's own link key, which only tagging puts there. */
export const hasPublicationLink = (copy: string, publicToken: string) =>
    copy.includes(`${new URLSearchParams({ [ANALYTICS_PUBLICATION_CAMPAIGN_KEY]: publicToken })}`);
