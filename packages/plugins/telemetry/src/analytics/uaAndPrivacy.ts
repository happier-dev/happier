import { createHash, createHmac, randomBytes } from 'node:crypto';

const botTokens = [
    ['googlebot', 'traditional_search'], ['bingbot', 'traditional_search'], ['duckduckbot', 'traditional_search'],
    ['yandexbot', 'traditional_search'], ['baiduspider', 'traditional_search'], ['applebot', 'traditional_search'],
    ['oai-searchbot', 'ai_search'], ['perplexitybot', 'ai_search'], ['claude-searchbot', 'ai_search'],
    ['chatgpt-user', 'user_retrieval'], ['perplexity-user', 'user_retrieval'], ['claude-user', 'user_retrieval'],
    ['gptbot', 'training'], ['claudebot', 'training'], ['ccbot', 'training'],
] as const;
const botTokenPattern = new RegExp(`(?:^|[^\\w-])(${botTokens.map(([token]) => token).join('|')})(?=$|[^\\w-])`, 'iu');
type BotToken = typeof botTokens[number];
const botIdentities = new Map<string, BotToken>(botTokens.map(token => [token[0], token]));
export type HttpClientClassification = {
    clientType: 'browser' | 'bot' | 'app';
    botFamily?: BotToken[0] | 'unknown';
    botPurpose?: BotToken[1] | 'unknown';
};

const browserTokens = [
    ['Edge', /Edg(?:e|A|iOS)?\/([0-9]+(?:\.[0-9]+)*)/iu],
    ['Opera', /(?:OPR|Opera)\/([0-9]+(?:\.[0-9]+)*)/iu],
    ['Samsung Internet', /SamsungBrowser\/([0-9]+(?:\.[0-9]+)*)/iu],
    ['Firefox', /(?:Firefox|FxiOS)\/([0-9]+(?:\.[0-9]+)*)/iu],
    ['Chrome', /(?:Chrome|CriOS|Chromium)\/([0-9]+(?:\.[0-9]+)*)/iu],
    ['Safari', /Version\/([0-9]+(?:\.[0-9]+)*).*Safari\//iu],
] as const;

function classifyBot(ua: string) {
    const token = botTokenPattern.exec(ua)?.[1]?.toLowerCase();
    const identity = token && botIdentities.get(token);
    if (identity) return { clientType: 'bot' as const, botFamily: identity[0], botPurpose: identity[1] };
    if (/(?:bot\b|crawler\b|spider\b|slurp\b|headlesschrome\/)/iu.test(ua)) {
        return { clientType: 'bot', botFamily: 'unknown', botPurpose: 'unknown' } as const;
    }
}

function browserIdentity(ua: string): { browser: string; browserVersion?: string } | undefined {
    for (const [browser, pattern] of browserTokens) {
        const version = pattern.exec(ua)?.[1];
        if (version) return { browser, browserVersion: version.length <= 32 ? version : undefined };
    }
    if (/Safari\//iu.test(ua)) return { browser: 'Safari' };
}

export function classifyHttpUserAgent(ua: string): HttpClientClassification {
    return classifyBot(ua) ?? { clientType: browserIdentity(ua) ? 'browser' as const : 'app' as const };
}

type AnalyticsUserAgent = {
    isBot: boolean;
    device?: string;
    browser?: string;
    browserVersion?: string;
    os?: string;
};

export function parseAnalyticsUserAgent(ua: string): AnalyticsUserAgent {
    if (classifyBot(ua)) return { isBot: true as const };
    const identity = browserIdentity(ua);
    if (!identity) return { isBot: false as const };
    const tablet = /iPad|Tablet/iu.test(ua) || (/Android/iu.test(ua) && !/Mobile/iu.test(ua));
    const device = tablet ? 'tablet' : /Mobile|iPhone|iPod/iu.test(ua) ? 'mobile' : 'desktop';
    const os = /iPhone|iPad|iPod/iu.test(ua) ? 'iOS' : /Android/iu.test(ua) ? 'Android'
        : /Windows/iu.test(ua) ? 'Windows' : /Mac OS/iu.test(ua) ? 'macOS'
            : /Linux/iu.test(ua) ? 'Linux' : 'Unknown';
    return { isBot: false as const, ...identity, device, os };
}

function readDimension(value: string | number | boolean | undefined): string | undefined {
    return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function resolveAnalyticsDimensions(
    browser: ReturnType<typeof parseAnalyticsUserAgent> | undefined,
    properties: Readonly<Record<string, string | number | boolean>> | undefined,
) {
    const platform = properties?.platform;
    const os = readDimension(properties?.os);
    const device = platform === 'ios' || platform === 'android' ? 'mobile' : platform === 'desktop' ? 'desktop' : undefined;
    return {
        device: browser?.device ?? device,
        browser: browser?.browser,
        os: browser?.os && browser.os !== 'Unknown' ? browser.os : os ?? browser?.os,
        appVersion: readDimension(properties?.appVersion),
    };
}

export function createDailyAnalyticsVisitorHash(options?: Readonly<{ visitorSaltSecret?: string }>) {
    const secret = options?.visitorSaltSecret?.trim() || undefined;
    let daily: { utcDate: string; salt: Buffer } | undefined;
    return (receivedAt: number, partition: string, ip: string, userAgent: string) => {
        const utcDate = new Date(receivedAt).toISOString().slice(0, 10);
        if (daily?.utcDate !== utcDate) {
            const salt = secret
                ? createHmac('sha256', secret).update(`happier:analytics:visitor-salt:v1:${utcDate}`).digest()
                : randomBytes(32);
            daily = { utcDate, salt };
        }
        return createHash('sha256').update(daily.salt).update(JSON.stringify([partition, ip, userAgent])).digest('hex');
    };
}
