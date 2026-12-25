import { isLoopbackHostname as isPotentiallyTrustworthyLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';

import {
    isLocalishHostname,
    isLoopbackHostname,
    isPrivateNetworkHostname,
} from '@/sync/domains/server/url/serverUrlClassification';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';

import type {
    AccessEndpointClientContext,
    AccessEndpointHostedHttpsCompatibility,
    AccessEndpointReachability,
} from './model';

export function normalizeAccessEndpointHttpBaseUrl(raw: unknown): string | null {
    const normalized = canonicalizeServerUrl(String(raw ?? ''));
    return normalized || null;
}

export function classifyAccessEndpointReachability(httpBaseUrl: string): AccessEndpointReachability {
    try {
        const url = new URL(httpBaseUrl);
        if (isLoopbackHostname(url.hostname)) return 'loopback';
        if (isPrivateNetworkHostname(url.hostname)) return 'private-network';
        if (isLocalishHostname(url.hostname)) return 'lan';
        return 'public';
    } catch {
        return 'public';
    }
}

/**
 * Chromium lets an HTTPS page call a loopback host over HTTP (fetch and WebSocket); WebKit blocks
 * both as mixed content (measured on Chromium 159 and WebKit 27.2). Only Chromium exposes
 * `navigator.userAgentData`, so every other engine keeps the mixed-content refusal.
 */
function engineAllowsLoopbackHttpFromHttps(): boolean {
    const nav = (globalThis as { navigator?: { userAgentData?: unknown } }).navigator;
    return nav?.userAgentData != null;
}

export function classifyAccessEndpointHostedHttpsCompatibility(params: Readonly<{
    httpBaseUrl: string;
    clientContext?: AccessEndpointClientContext | string;
}>): AccessEndpointHostedHttpsCompatibility {
    if (params.clientContext !== 'hosted-https-web') return 'not-applicable';

    try {
        const url = new URL(params.httpBaseUrl);
        if (url.protocol === 'https:') return 'compatible';
        if (url.protocol === 'http:') {
            return isPotentiallyTrustworthyLoopbackHostname(url.hostname) && engineAllowsLoopbackHttpFromHttps()
                ? 'compatible' : 'mixed-content-blocked';
        }
        return 'requires-configuration';
    } catch {
        return 'unknown';
    }
}

export function deriveAccessEndpointWsBaseUrl(httpBaseUrl: string): string | null {
    const normalized = normalizeAccessEndpointHttpBaseUrl(httpBaseUrl);
    if (!normalized) return null;

    try {
        const url = new URL(normalized);
        if (url.protocol === 'https:') url.protocol = 'wss:';
        else if (url.protocol === 'http:') url.protocol = 'ws:';
        else return null;
        return url.toString().replace(/\/+$/, '');
    } catch {
        return null;
    }
}
