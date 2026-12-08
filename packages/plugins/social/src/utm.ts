export type GrowthLinkTracking = { site: string; network: string; publicToken: string };

export function tagGrowthLinks(copy: string, { site, network, publicToken }: GrowthLinkTracking) {
    const target = URL.parse(site);
    if (!target || !['https:', 'http:'].includes(target.protocol) || target.username || target.password) return copy;
    const root = target.pathname.replace(/\/$/u, '');
    return copy.replace(/https?:\/\/[^\s<>()\[\]"'`]+/gu, raw => {
        const link = raw.replace(/[.,!?;:]+$/u, '');
        const url = URL.parse(link);
        if (!url || url.origin !== target.origin || url.username || url.password ||
            (url.pathname !== root && !url.pathname.startsWith(root + '/'))) return raw;
        for (const [name, value] of Object.entries({ utm_source: network, utm_medium: 'social', utm_campaign: publicToken })) {
            if (!url.searchParams.has(name)) url.searchParams.set(name, value);
        }
        return url.href + raw.slice(link.length);
    });
}
