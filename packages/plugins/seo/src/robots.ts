export const CRAWLER_AGENT = 'HappierSEO';
export const crawlerPurposes = {
    traditional_search: ['Googlebot', 'Bingbot'],
    ai_search: ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'],
    user_retrieval: ['ChatGPT-User', 'Claude-User', 'Perplexity-User'],
    training: ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended'],
} as const;
export type CrawlerPurpose = keyof typeof crawlerPurposes;

const CRAWLER_MATRIX_ENTRIES: readonly Readonly<{ agent: string; agentLower: string; purpose: CrawlerPurpose }>[] =
    (Object.keys(crawlerPurposes) as CrawlerPurpose[]).flatMap(purpose =>
        crawlerPurposes[purpose].map(agent => ({ agent, agentLower: agent.toLowerCase(), purpose })),
    );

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
    const rulesByAgent = new Map<string, Rule[]>();
    for (const candidate of groups) {
        for (const agentName of new Set(candidate.agents)) {
            let list = rulesByAgent.get(agentName);
            if (!list) {
                list = [];
                rulesByAgent.set(agentName, list);
            }
            for (const rule of candidate.rules) list.push(rule);
        }
    }
    for (const rules of rulesByAgent.values()) {
        rules.sort((a, b) => (b.length - a.length) || (Number(b.allow) - Number(a.allow)));
    }
    const wildcardRules = rulesByAgent.get('*') ?? [];
    function allowsPath(agentLower: string, path: string): boolean {
        const rules = rulesByAgent.get(agentLower) ?? wildcardRules;
        for (let i = 0; i < rules.length; i += 1) {
            const rule = rules[i]!;
            if (rule.matches(path)) return rule.allow;
        }
        return true;
    }
    function allows(agent: string, url: URL) {
        return allowsPath(agent.toLowerCase(), matchOctets(url.pathname + url.search));
    }
    return { sitemaps, allows, matrix(url: URL) {
        const path = matchOctets(url.pathname + url.search);
        return CRAWLER_MATRIX_ENTRIES.map(({ agent, agentLower, purpose }) => ({
            agent, purpose, allowed: allowsPath(agentLower, path),
        }));
    } };
}

export const noindex = (value: string | null) => !!value?.toLowerCase().split(/[\s,]+/).some(token => token === 'noindex' || token === 'none');
