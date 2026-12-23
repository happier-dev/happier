import { isIP } from 'node:net';
import proxyAddr from '@fastify/proxy-addr';
import { readHomeTrustedProxies, readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG } from './apiRateLimitDefaults';

function readProxySelection(env: NodeJS.ProcessEnv): string | undefined {
    return readServerConfig(env, API_RATE_LIMIT_GLOBAL_SERVER_CONFIG.HAPPIER_SERVER_TRUST_PROXY)?.trim();
}

/** Accept only individually named gateway peers. The generic proxy setting also accepts networks. */
export function hasDedicatedCertificateGateways(env: NodeJS.ProcessEnv): boolean {
    const selection = readHomeTrustedProxies(readProxySelection(env));
    return selection.kind === 'list' && selection.addresses.every((entry) => {
        const [address, prefix, extra] = entry.split('/');
        const family = isIP(address);
        return family !== 0 && extra === undefined
            && (prefix === undefined || prefix === (family === 4 ? '32' : '128'));
    });
}

export type ApiProxyTrust = boolean | ((address: string, hop: number) => boolean);

export function resolveApiTrustProxy(env: Record<string, string | undefined>): ApiProxyTrust | undefined {
    const value = readProxySelection(env);
    const selection = readHomeTrustedProxies(value);
    if (selection.kind === 'unset') return undefined;
    if (selection.kind === 'all') return true;
    if (selection.kind === 'none') return false;
    if (value && /^\d+$/.test(value)) {
        throw new Error(
            `Invalid HAPPIER_SERVER_TRUST_PROXY: ${value}. Hop counts are not supported; ` +
                "list your proxies' addresses or CIDRs instead, comma-separated (for example 127.0.0.1 or 10.0.0.0/8).",
        );
    }
    return proxyAddr.compile([...selection.addresses]);
}
