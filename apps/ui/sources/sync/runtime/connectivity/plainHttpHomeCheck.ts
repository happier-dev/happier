import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';

import { HOME_IDENTITY_MISMATCH_AUTH_CODE } from '@/auth/flows/authenticationFailure';
import { getSavedHomeConnectionSnapshot } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';

type HomeAddress = Readonly<{
    serverUrl: string;
    runtimeOrigin?: string | null;
    /** The identity a sign-in expects at a server that is not a saved Home, an account service for one. */
    serverIdentityId?: string;
}>;

/** The identity expected at a server reached over plain HTTP, the saved Home's first, or null when this address needs no comparison. */
export function readPlainHttpHomeIdentity(target: HomeAddress): string | null {
    let origin: URL;
    try { origin = new URL(target.runtimeOrigin || target.serverUrl); } catch { return null; }
    if (origin.protocol !== 'http:') return null;
    const descriptor = getSavedHomeConnectionSnapshot({
        canonicalServerUrl: canonicalizeServerUrl(target.serverUrl),
    })?.homeConnectionDescriptor;
    if (!descriptor) return target.serverIdentityId || null;
    // A native Iroh lease is reached through its own loopback listener, not a network address.
    if (isLoopbackHostname(origin.hostname) && descriptor.endpoints.some((endpoint) => endpoint.kind === 'iroh')) return null;
    return descriptor.homeServerIdentityId;
}

/**
 * Asks the machine at a plain-HTTP address for its public identity again, the way the first connect does,
 * and compares it with the saved one. The machine reports that identity about itself: this stops a different
 * machine that took over the address, not someone who deliberately imitates the Home.
 */
export async function checkPlainHttpHome(target: HomeAddress & Readonly<{ signal?: AbortSignal }>): Promise<
    'same_home' | 'another_machine' | 'unreachable'
> {
    const serverIdentityId = readPlainHttpHomeIdentity(target);
    if (!serverIdentityId) return 'same_home';
    // Lazy: the features client itself reads readiness through the reachability pool.
    const { verifyHomeEndpointIdentity } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const identity = await verifyHomeEndpointIdentity({
        canonicalServerUrl: target.serverUrl,
        runtimeOrigin: target.runtimeOrigin || target.serverUrl,
        serverIdentityId,
        force: true,
        ...(target.signal ? { signal: target.signal } : {}),
    });
    if (identity.kind === 'verified') return 'same_home';
    // A login page, a router or an unreadable reply names no Home: it gets no sign-in, but nothing says another Home is there.
    return identity.kind === 'identity_mismatch' && identity.namesAnotherHome ? 'another_machine' : 'unreachable';
}

/** The typed refusal both the readiness state and a held request carry. The saved sign-in and identity stay. */
export const ANOTHER_MACHINE_FAILURE = Object.freeze({ code: HOME_IDENTITY_MISMATCH_AUTH_CODE, retryable: true });
