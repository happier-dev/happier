import { isStackContext } from './serverContext';
import { readWebRuntimeConfigServerUrl } from '@/sync/runtime/webRuntimeConfig';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';

function trimNonEmpty(value: string | undefined): string {
    if (!value) return '';
    return value.trim();
}

export function readConfiguredServerUrlEnvRaw(): string {
    const policy = readOrganizationPolicy();
    const home = policy.status === 'loaded' ? policy.policy.home : undefined;
    if (home?.locked) return home.url;

    const webRuntimeUrl = readWebRuntimeConfigServerUrl();
    if (webRuntimeUrl) return webRuntimeUrl;

    const happierUrl = trimNonEmpty(process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL);
    if (happierUrl) return happierUrl;

    const happyUrl = trimNonEmpty(process.env.EXPO_PUBLIC_HAPPY_SERVER_URL);
    if (happyUrl) return happyUrl;

    const genericUrl = trimNonEmpty(process.env.EXPO_PUBLIC_SERVER_URL);
    if (genericUrl) return genericUrl;

    return trimNonEmpty(home?.url);
}

function isWebRuntime(): boolean {
    return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function isPrivateIpv4Hostname(rawHost: string): boolean {
    const host = String(rawHost ?? '').trim();
    const match = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (!match) return false;
    const parts = match.slice(1).map((p) => Number(p));
    if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    return false;
}

let cachedRewriteRawUrl: string | undefined;
let cachedRewriteWebHost: string | undefined;
let cachedRewriteResult = '';

function maybeRewriteStackServerUrlToLoopbackHostname(rawUrl: string): string {
    const value = typeof rawUrl === 'string' ? rawUrl.trim() : String(rawUrl ?? '').trim();
    if (!value) return '';
    if (!isWebRuntime()) return value;
    if (!isStackContext()) return value;

    const webHost = String(window.location?.hostname ?? '').trim();
    if (value === cachedRewriteRawUrl && webHost === cachedRewriteWebHost) {
        return cachedRewriteResult;
    }

    let rewritten = value;
    if (isLoopbackHostname(webHost)) {
        const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value);
        try {
            const parsed = new URL(hasScheme ? value : `https://${value}`);
            if (isPrivateIpv4Hostname(parsed.hostname)) {
                parsed.hostname = webHost;
                rewritten = parsed.toString();
            }
        } catch {
            // Leave invalid URL unchanged.
        }
    }

    cachedRewriteRawUrl = value;
    cachedRewriteWebHost = webHost;
    cachedRewriteResult = rewritten;
    return rewritten;
}

export function readConfiguredServerUrlEnv(): string {
    return maybeRewriteStackServerUrlToLoopbackHostname(
        readConfiguredServerUrlEnvRaw(),
    );
}
