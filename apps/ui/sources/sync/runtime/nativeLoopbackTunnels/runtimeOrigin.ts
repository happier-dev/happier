import { resolveHomeCarrierPreferredTransport } from '@happier-dev/cli-common/homeEnrollment';

import type { ActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot, getSavedHomeConnectionSnapshot, getServerProfileById, listServerProfiles, resolveHomeCarrierDescriptor, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl, createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { isLoopbackServerUrl } from '@/sync/domains/server/url/serverUrlClassification';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';

function resolveSelectedHomeCarrierDescriptor(serverId: string) {
    const profile = getServerProfileById(serverId);
    return profile ? resolveHomeCarrierDescriptor(profile) : null;
}

/** Homes whose carrier is selected by policy (see `resolveHomeCarrierDescriptor`) require its publication, including HTTPS. */
export function isServerRuntimeTransportPublished(snapshot: Pick<ActiveServerSnapshot, 'serverId' | 'carrier'>): boolean {
    return snapshot.carrier !== undefined
        || !resolveSelectedHomeCarrierDescriptor(snapshot.serverId);
}

/**
 * The same rule for any Home addressed by URL: a saved descriptor-backed Home at this
 * canonical URL is reached only through a transport its carrier policy selected.
 */
export function doesHomeUrlRequireSelectedTransport(serverUrl: string): boolean {
    const canonical = canonicalizeServerUrl(serverUrl);
    return !!canonical && listServerProfiles().some((profile) => !!resolveHomeCarrierDescriptor(profile)
        && [profile.serverUrl, profile.canonicalServerUrl].some((url) => !!url && canonicalizeServerUrl(url) === canonical));
}

/**
 * A non-local Iroh Home's loopback address names a listener on its own machine. The connection owner publishes
 * that address only after the Home answering there proved its identity, as in the web app a Home serves itself.
 */
export function requiresSelectedTransportAtCanonicalLoopback(profile: ServerProfile | null, runtimeOrigin: string): boolean {
    if (!profile?.serverIdentityId || profile.personalHomeBootstrapCompleted || !isLoopbackServerUrl(runtimeOrigin)) return false;
    const canonical = profile.canonicalServerUrl ?? profile.serverUrl;
    if (createServerUrlComparableKey(runtimeOrigin) !== createServerUrlComparableKey(canonical)) return false;
    const active = getActiveServerSnapshot();
    if (active.carrier === 'https' && areServerProfileIdentifiersEquivalent(active.serverId, profile.id)) return false;
    const descriptor = resolveHomeCarrierDescriptor(profile);
    return !!descriptor && resolveHomeCarrierPreferredTransport(descriptor) === 'iroh';
}

/**
 * The origin this device reaches a saved Home at, by its canonical URL, when that is not the canonical URL
 * itself: the address the person kept, or the origin the web app was opened from. Null when the Home is
 * reached at its canonical URL. Requests and readiness probes that know only a Home's URL, before any
 * transport owner has published a runtime origin, consume this instead of dialling the canonical URL.
 */
export function resolveSavedHomeRuntimeOrigin(serverUrl: string): string | null {
    const canonical = canonicalizeServerUrl(serverUrl);
    return canonical ? getSavedHomeConnectionSnapshot({ canonicalServerUrl: canonical })?.runtimeOrigin ?? null : null;
}

/** Resolves the ephemeral data-plane origin without changing the stable Home identity. */
export function resolveServerRuntimeOrigin(snapshot: Readonly<{
    serverUrl: string;
    runtimeOrigin?: string;
    carrier?: 'https' | 'iroh';
}>): string {
    if ((snapshot.carrier === 'iroh' || snapshot.carrier === 'https') && typeof snapshot.runtimeOrigin === 'string' && snapshot.runtimeOrigin.trim()) {
        const candidate = snapshot.runtimeOrigin.trim().replace(/\/+$/, '');
        try {
            const parsed = new URL(candidate);
            if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) {
                return candidate;
            }
        } catch {
            // An invalid native origin must never replace the stable Home URL.
        }
    }
    return String(snapshot.serverUrl ?? '').trim().replace(/\/+$/, '');
}

export function resolveActiveServerRuntimeOrigin(snapshot: ActiveServerSnapshot): string {
    if (!isServerRuntimeTransportPublished(snapshot)) throw new ServerScopedTransportUnavailableError();
    return resolveServerRuntimeOrigin(snapshot);
}
