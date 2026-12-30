/**
 * /tools/llms-txt: the two files the generator writes. Pure, so the page and its tests read the same output.
 *
 * llms.txt follows the proposal at llmstxt.org: an H1 name, a one-line blockquote summary, optional free text, then H2
 * sections of `- [title](url): note` links. A section titled "Optional" marks links a reader may skip.
 */

export type LlmsLink = { title: string; url: string; note: string };
export type LlmsSection = { title: string; links: LlmsLink[] };
export type LlmsTxtInput = { name: string; summary: string; details: string; sections: LlmsSection[] };

/** One link per line: `Title | https://url | optional note`. A line without a URL is skipped; a missing title becomes the URL. */
export function parseLinkLines(text: string): LlmsLink[] {
    const links: LlmsLink[] = [];
    for (const line of text.split('\n')) {
        const [title = '', url = '', ...rest] = line.split('|').map((part) => part.trim());
        if (!url) continue;
        links.push({ title: title || url, url, note: rest.join(' | ') });
    }
    return links;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export function buildLlmsTxt({ name, summary, details, sections }: LlmsTxtInput): string {
    const blocks = [`# ${oneLine(name) || 'Your project'}`];
    if (oneLine(summary)) blocks.push(`> ${oneLine(summary)}`);
    if (details.trim()) blocks.push(details.trim());
    for (const section of sections) {
        if (section.links.length === 0) continue;
        const lines = section.links.map((link) => `- [${link.title}](${link.url})${link.note ? `: ${link.note}` : ''}`);
        blocks.push(`## ${oneLine(section.title)}`, lines.join('\n'));
    }
    return `${blocks.join('\n\n')}\n`;
}

export type BotPolicy = 'allow' | 'block';

/** The AI crawlers the generator offers, in the order they render. Purposes are the operators' own published descriptions. */
export const AI_BOTS = [
    { token: 'GPTBot', owner: 'OpenAI', purpose: 'Collects pages that may be used to train OpenAI’s models.' },
    { token: 'OAI-SearchBot', owner: 'OpenAI', purpose: 'Finds pages to show and link in ChatGPT search answers. Not used for training.' },
    { token: 'ClaudeBot', owner: 'Anthropic', purpose: 'Collects pages that may be used to train Anthropic’s Claude models.' },
    { token: 'PerplexityBot', owner: 'Perplexity', purpose: 'Indexes pages so Perplexity can cite and link them in its answers.' },
    {
        token: 'Google-Extended',
        owner: 'Google',
        purpose: 'Controls whether Gemini may train on or ground answers with your pages. Has no effect on Google Search.',
    },
] as const;

export type BotToken = (typeof AI_BOTS)[number]['token'];

export type RobotsInput = {
    bots: Partial<Record<BotToken, BotPolicy>>;
    /** Paths every crawler should skip. A missing leading slash is added. */
    privatePaths: string[];
    sitemapUrl: string;
};

export function buildRobotsTxt({ bots, privatePaths, sitemapUrl }: RobotsInput): string {
    const disallows = privatePaths
        .map((path) => path.trim())
        .filter(Boolean)
        .map((path) => `Disallow: ${path.startsWith('/') ? path : `/${path}`}`);
    // A crawler obeys only the most specific group naming it, so each allowed bot repeats the private paths.
    const allowGroup = (agent: string) => [`User-agent: ${agent}`, ...(disallows.length ? disallows : ['Allow: /'])].join('\n');
    const groups = AI_BOTS.map(({ token }) =>
        (bots[token] ?? 'allow') === 'block' ? `User-agent: ${token}\nDisallow: /` : allowGroup(token),
    );
    groups.push(allowGroup('*'));
    if (sitemapUrl.trim()) groups.push(`Sitemap: ${sitemapUrl.trim()}`);
    return `${groups.join('\n\n')}\n`;
}
