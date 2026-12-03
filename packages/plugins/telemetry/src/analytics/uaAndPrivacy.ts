import { createHash, randomBytes } from 'node:crypto';

export function parseAnalyticsUserAgent(ua: string) {
    const tablet = /iPad|Tablet/iu.test(ua) || (/Android/iu.test(ua) && !/Mobile/iu.test(ua));
    const device = tablet ? 'tablet' : /Mobile|iPhone|iPod/iu.test(ua) ? 'mobile' : 'desktop';
    const browser = /Edg(?:A|iOS)?\//u.test(ua) ? 'Edge' : /(?:OPR|Opera)\//u.test(ua) ? 'Opera'
        : /(?:Firefox|FxiOS)\//u.test(ua) ? 'Firefox' : /(?:Chrome|CriOS)\//u.test(ua) ? 'Chrome'
            : /Safari\//u.test(ua) ? 'Safari' : 'Unknown';
    const os = /iPhone|iPad|iPod/iu.test(ua) ? 'iOS' : /Android/iu.test(ua) ? 'Android'
        : /Windows/iu.test(ua) ? 'Windows' : /Mac OS/iu.test(ua) ? 'macOS'
            : /Linux/iu.test(ua) ? 'Linux' : 'Unknown';
    return { device, browser, os };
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
        os: browser && browser.os !== 'Unknown' ? browser.os : os ?? browser?.os,
        appVersion: readDimension(properties?.appVersion),
    };
}

export function createDailyAnalyticsVisitorHash() {
    let daily: { day: number; salt: Buffer } | undefined;
    return (receivedAt: number, partition: string, ip: string, userAgent: string) => {
        const day = Math.floor(receivedAt / 86_400_000);
        if (daily?.day !== day) daily = { day, salt: randomBytes(32) };
        return createHash('sha256').update(daily.salt).update(JSON.stringify([partition, ip, userAgent])).digest('hex');
    };
}
