import { ANALYTICS_PUBLICATION_CAMPAIGN_KEY } from '@happier-dev/analytics/attribution';
import { trimPublicationLink } from './publicationLink.js';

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
        const link = trimPublicationLink(raw);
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

/** Whether published copy carries this publication's own link key, which only tagging puts there. */
export const hasPublicationLink = (copy: string, publicToken: string) =>
    copy.includes(`${new URLSearchParams({ [ANALYTICS_PUBLICATION_CAMPAIGN_KEY]: publicToken })}`);

const TRACKING = /^(?:utm_\w+|happier_post)=/u;

/** A post's words where they are read, not sent: each link as its address, without the scheme or our tracking. */
export function readableLinks(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"]+/gu, link => {
    const [address = '', query] = link.replace(/^https?:\/\//u, '').split('?', 2);
    const kept = query?.split('&').filter(pair => !TRACKING.test(pair)).join('&');
    return `${address.replace(/\/$/u, '')}${kept ? `?${kept}` : ''}`;
  });
}
