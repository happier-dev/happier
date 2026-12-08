import { assessProviderEndpoint } from '@happier-dev/protocol/providers/safety/url';
import type { VoiceSpeechEndpointPolicy } from '@happier-dev/protocol';

function unavailable(): Error {
    return Object.assign(new Error('provider_unavailable'), { code: 'provider_unavailable' });
}

function isWithinBasePath(base: URL, request: URL): boolean {
    const basePath = base.pathname.replace(/\/+$/u, '');
    return request.pathname === basePath || request.pathname.startsWith(`${basePath}/`);
}

/**
 * Keeps contribution-owned speech HTTP on the exact configured origin and base
 * path, and plaintext HTTP behind the origin- and machine-bound consent. The
 * destination address itself is checked by the transport at connection time
 * through `assertVoiceSpeechPlaintextDestinationLocal`.
 */
export function assertVoiceSpeechHttpRecipient(input: Readonly<{
    policy: VoiceSpeechEndpointPolicy;
    requestUrl: string;
}>): void {
    let base: URL;
    let request: URL;
    try {
        base = new URL(input.policy.normalizedBaseUrl);
        request = new URL(input.requestUrl);
    } catch {
        throw unavailable();
    }
    if (
        request.origin !== input.policy.origin
        || request.origin !== base.origin
        || request.search.length > 0
        || request.hash.length > 0
        || !isWithinBasePath(base, request)
        || (request.protocol === 'http:' && !input.policy.insecureHttpConfirmed)
    ) throw unavailable();
}

/** Plaintext speech may only connect to a loopback or private-network address. */
export function assertVoiceSpeechPlaintextDestinationLocal(address: string): void {
    try {
        assessProviderEndpoint(`http://${address.includes(':') ? `[${address}]` : address}/`, { privateNetworkConfirmed: true });
    } catch {
        throw unavailable();
    }
}
