import { createServerUrlComparableKey as createProtocolServerUrlComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import { sanitizeBugReportUrl } from '@happier-dev/protocol/bugs/reports/sanitize';

import { isLocalishHostname } from './serverUrlClassification';

const SERVER_URL_CANONICAL_CACHE_LIMIT = 256;

const canonicalServerUrlCache = new Map<string, string>();
const comparableServerUrlCache = new Map<string, string>();

let lastCanonicalRaw: string | undefined;
let lastCanonicalValue = '';
let lastComparableRaw: string | undefined;
let lastComparableValue = '';

function readBoundedCache(cache: Map<string, string>, key: string): string | undefined {
    const value = cache.get(key);
    if (value === undefined) return undefined;
    if (cache.size >= SERVER_URL_CANONICAL_CACHE_LIMIT) {
        cache.delete(key);
        cache.set(key, value);
    }
    return value;
}

function writeBoundedCache(cache: Map<string, string>, key: string, value: string): string {
    cache.set(key, value);
    while (cache.size > SERVER_URL_CANONICAL_CACHE_LIMIT) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        cache.delete(oldestKey);
    }
    return value;
}

function canonicalizeServerUrlUncached(raw: string): string {
    const value = raw.trim();
    if (!value) return '';
    const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value);
    try {
        const parsed = new URL(hasScheme ? value : `https://${value}`);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        parsed.username = '';
        parsed.password = '';
        if (!hasScheme) {
            parsed.protocol = isLocalishHostname(parsed.hostname) ? 'http:' : 'https:';
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        parsed.search = '';
        parsed.hash = '';
        return parsed.toString().replace(/\/+$/, '');
    } catch {
        return '';
    }
}

export function canonicalizeServerUrl(raw: string): string {
    const key = typeof raw === 'string' ? raw : String(raw ?? '');
    if (!key) return '';
    if (key === lastCanonicalRaw) return lastCanonicalValue;
    const cached = readBoundedCache(canonicalServerUrlCache, key);
    if (cached !== undefined) {
        lastCanonicalRaw = key;
        lastCanonicalValue = cached;
        return cached;
    }
    const next = writeBoundedCache(canonicalServerUrlCache, key, canonicalizeServerUrlUncached(key));
    lastCanonicalRaw = key;
    lastCanonicalValue = next;
    return next;
}

/**
 * Resolves a descriptor-provided independent HTTPS ingress. Unlike ordinary
 * server URL entry, this boundary requires an explicit HTTPS URL and rejects
 * embedded credentials rather than silently carrying or stripping them.
 */
export function resolveIndependentHttpsServerOrigin(raw: string): string | null {
    const value = String(raw ?? '').trim();
    if (!value) return null;
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    } catch {
        return null;
    }
    return canonicalizeServerUrl(value) || null;
}

/** Certificate consent is scoped to the TLS origin. Host aliases and path prefixes have different roles. */
export function resolveHomeClientCertificateOrigin(raw: string, use: 'address' | 'socket' = 'address'): string | null {
    const value = raw.trim();
    if (!value) return null;
    const explicit = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value);
    if (!explicit && use === 'socket') return null;
    try {
        const parsed = new URL(explicit ? value : `https://${value}`);
        if (parsed.username || parsed.password || (!explicit && isLocalishHostname(parsed.hostname))) return null;
        if (use === 'socket' && parsed.protocol === 'wss:') parsed.protocol = 'https:';
        return parsed.protocol === 'https:' ? parsed.origin : null;
    } catch {
        return null;
    }
}

export function createServerUrlComparableKey(raw: string): string {
    const key = typeof raw === 'string' ? raw : String(raw ?? '');
    if (!key) return '';
    if (key === lastComparableRaw) return lastComparableValue;
    const cached = readBoundedCache(comparableServerUrlCache, key);
    if (cached !== undefined) {
        lastComparableRaw = key;
        lastComparableValue = cached;
        return cached;
    }
    const canonical = canonicalizeServerUrl(key);
    if (!canonical) return '';
    let next: string;
    try {
        next = writeBoundedCache(comparableServerUrlCache, key, createProtocolServerUrlComparableKey(canonical));
    } catch {
        next = writeBoundedCache(comparableServerUrlCache, key, '');
    }
    lastComparableRaw = key;
    lastComparableValue = next;
    return next;
}

/** Diagnostics compare endpoints, including their paths, rather than credential scopes alone. */
export function createDiagnosticServerUrlKey(raw: string): string {
    const sanitized = sanitizeBugReportUrl(raw) ?? raw;
    const canonical = canonicalizeServerUrl(sanitized);
    // A malformed nonempty URL is not evidence that two endpoints are equivalent.
    if (!canonical) return sanitized.replace(/\/+$/, '');
    const path = new URL(canonical).pathname;
    return `${createServerUrlComparableKey(canonical)}${path === '/' ? '' : path}`;
}
