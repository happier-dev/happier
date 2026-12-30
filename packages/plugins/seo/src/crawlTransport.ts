import dns from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { isPublicOutboundIpAddress } from '@happier-dev/plugin-sdk/http/outbound-address';

export type CrawlLookup = (hostname: string) => Promise<readonly LookupAddress[]>;
type CrawlConnection = Readonly<{ hostname: string; addresses: readonly LookupAddress[]; startedAt: number }>;
const lookupAllCrawlAddresses: CrawlLookup = hostname => dns.lookup(hostname, { all: true });

/** One crawl asks for each host's addresses once. */
export function createCrawlLookup(lookup = lookupAllCrawlAddresses): CrawlLookup {
    const resolved = new Map<string, readonly LookupAddress[]>();
    return async hostname => {
        const addresses = resolved.get(hostname);
        if (addresses) return addresses;
        const answer = await lookup(hostname);
        resolved.set(hostname, answer);
        return answer;
    };
}

export async function publicCrawlConnection(
    url: URL, lookup: CrawlLookup = lookupAllCrawlAddresses, allowPrivate = false,
): Promise<CrawlConnection> {
    const startedAt = performance.now();
    const hostname = url.hostname.replace(/^\[|\]$|\.$/g, '');
    const deny = () => new PluginError({ code: 'site_address_disallowed', message: 'SEO can only crawl public site addresses.' });
    if (!allowPrivate && (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal'))) throw deny();
    const family = isIP(hostname);
    const addresses = family ? [{ address: hostname, family }] : await lookup(hostname);
    if (addresses.length === 0 || !allowPrivate && !addresses.every(isPublicOutboundIpAddress)) throw deny();
    return { hostname, addresses, startedAt };
}

export const isCrawlRedirect = (status: number) => [301, 302, 303, 307, 308].includes(status);
// Preserve the finite HTTP body's 32 MiB buffering limit for untrusted sites.
export const MAX_PAGE_BYTES = 32 * 1024 * 1024;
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
