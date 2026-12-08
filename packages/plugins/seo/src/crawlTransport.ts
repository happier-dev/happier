import dns from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { HttpService } from '@happier-dev/plugin-sdk/http';

const blockedV4 = new BlockList();
for (const [network, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blockedV4.addSubnet(network, bits, 'ipv4');

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
for (const [network, bits] of [
    ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) blockedV6.addSubnet(network, bits, 'ipv6');

function isPublic({ address, family }: LookupAddress): boolean {
    if (isIP(address) !== family) return false;
    if (family === 4) return !blockedV4.check(address, 'ipv4');
    return family === 6 && globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
}

export type CrawlLookup = (hostname: string) => Promise<readonly LookupAddress[]>;
type CrawlConnection = Readonly<{ hostname: string; addresses: readonly LookupAddress[]; startedAt: number }>;

export async function publicCrawlConnection(
    url: URL, lookup: CrawlLookup = (hostname) => dns.lookup(hostname, { all: true }),
): Promise<CrawlConnection> {
    const startedAt = performance.now();
    const hostname = url.hostname.replace(/^\[|\]$|\.$/g, '');
    const deny = () => new PluginError({ code: 'site_address_disallowed', message: 'SEO can only crawl public site addresses.' });
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) throw deny();
    const family = isIP(hostname);
    const addresses = family ? [{ address: hostname, family }] : await lookup(hostname);
    if (addresses.length === 0 || !addresses.every(isPublic)) throw deny();
    return { hostname, addresses, startedAt };
}

export const isCrawlRedirect = (status: number) => [301, 302, 303, 307, 308].includes(status);
// Preserve the finite HTTP body's 32 MiB buffering limit for untrusted sites.
const MAX_PAGE_BYTES = 32 * 1024 * 1024;
type PageRequest = Pick<Parameters<HttpService['request']>[0], 'headers' | 'responseBody'>;
type TimedPageResponse = Awaited<ReturnType<HttpService['request']>> & { ttfbMs: number };

export async function requestPinnedPage(
    target: URL, { hostname, addresses, startedAt }: CrawlConnection, input: PageRequest, signal: AbortSignal,
): Promise<TimedPageResponse> {
    const httpsTarget = target.protocol === 'https:';
    const { response, ttfbMs } = await new Promise<{ response: IncomingMessage; ttfbMs: number }>((resolve, reject) => {
        const request = (httpsTarget ? https : http).request({
            protocol: target.protocol, hostname, port: target.port || undefined, path: target.pathname + target.search,
            method: 'GET', headers: { ...input.headers, 'Accept-Encoding': 'identity' }, agent: false, signal,
            ...(httpsTarget && !isIP(hostname) ? { servername: hostname } : {}),
            lookup: (_hostname, options, callback) => {
                if (options.all) callback(null, [...addresses]);
                else callback(null, addresses[0]!.address, addresses[0]!.family);
            },
        }, response => resolve({ response, ttfbMs: Math.round(performance.now() - startedAt) }));
        request.once('error', reject);
        request.end();
    });
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.headers)) {
        if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(', ') : value;
    }
    const status = response.statusCode ?? 0;
    if (input.responseBody === 'discard' || status === 429 || isCrawlRedirect(status)) {
        response.destroy();
        return { status, finalUrl: target.href, headers, body: new Uint8Array(), ttfbMs };
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
        bytes += chunk.byteLength;
        if (bytes > MAX_PAGE_BYTES) throw new Error('SEO crawl response exceeds the HTTP body limit.');
        chunks.push(chunk);
    }
    return { status, finalUrl: target.href, headers, body: Buffer.concat(chunks, bytes), ttfbMs };
}
