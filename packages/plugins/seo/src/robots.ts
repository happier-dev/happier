export const CRAWLER_AGENT = 'HappierSEO';
export const crawlerPurposes = {
    traditional_search: ['Googlebot', 'Bingbot'],
    ai_search: ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'],
    user_retrieval: ['ChatGPT-User', 'Claude-User', 'Perplexity-User'],
    training: ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended'],
} as const;
export type CrawlerPurpose = keyof typeof crawlerPurposes;

type Rule = { matches(path: string): boolean; length: number; allow: boolean };
type Group = { agents: string[]; rules: Rule[] };

function matchOctets(value: string) {
    return encodeURI(value).replace(/%25([\da-f]{2})/gi, (_, pair: string) => {
        const character = String.fromCharCode(parseInt(pair, 16));
        return /^[\w.~-]$/.test(character) ? character : '%' + pair.toUpperCase();
    });
}

function parseRule(value: string, allow: boolean): Rule | undefined {
    if (!value.startsWith('/')) return;
    const anchored = value.endsWith('$');
    const pattern = matchOctets(anchored ? value.slice(0, -1) : value);
    const [prefix, ...wildcards] = pattern.split('*');
    const suffix = anchored ? wildcards.pop() : undefined;
    return {
        matches(path) {
            if (!path.startsWith(prefix)) return false;
            if (anchored && suffix === undefined) return path === prefix;
            if (suffix !== undefined && !path.endsWith(suffix)) return false;
            const end = path.length - (suffix?.length ?? 0);
            let offset = prefix.length;
            for (const part of wildcards) {
                if (!part) continue;
                const index = path.indexOf(part, offset);
                if (index < 0) return false;
                offset = index + part.length;
                if (offset > end) return false;
            }
            return offset <= end;
        },
        length: pattern.replace(/%[\dA-F]{2}/g, '.').length + Number(anchored), allow,
    };
}

export function parseRobots(body: string) {
    const groups: Group[] = [];
    const sitemaps: string[] = [];
    let group: Group | undefined;
    let hasRules = false;
    for (const line of body.split(/\r\n|\n|\r/)) {
        const match = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line);
        if (!match) continue;
        const field = match[1].toLowerCase();
        const value = match[2].trim();
        if (field === 'sitemap') sitemaps.push(value);
        if (field === 'user-agent' && /^(?:[a-z0-9_-]+|\*)$/i.test(value)) {
            if (!group || hasRules) {
                group = { agents: [], rules: [] };
                groups.push(group);
                hasRules = false;
            }
            group.agents.push(value.toLowerCase());
        }
        if (group && (field === 'allow' || field === 'disallow')) {
            hasRules = true;
            const rule = parseRule(value, field === 'allow');
            if (rule) group.rules.push(rule);
        }
    }
    function allows(agent: string, url: URL) {
        const exact = groups.filter(candidate => candidate.agents.includes(agent.toLowerCase()));
        const candidates = exact.length ? exact : groups.filter(candidate => candidate.agents.includes('*'));
        const path = matchOctets(url.pathname + url.search);
        let best: Rule | undefined;
        for (const { rules } of candidates) for (const rule of rules) {
            if (rule.matches(path) && (!best || rule.length > best.length || (rule.length === best.length && rule.allow))) best = rule;
        }
        return best?.allow ?? true;
    }
    return { sitemaps, allows, matrix(url: URL) {
        return (Object.keys(crawlerPurposes) as CrawlerPurpose[]).flatMap(purpose =>
            crawlerPurposes[purpose].map(agent => ({ agent, purpose, allowed: allows(agent, url) })));
    } };
}

export const noindex = (value: string | null) => !!value?.toLowerCase().split(/[\s,]+/).some(token => token === 'noindex' || token === 'none');
