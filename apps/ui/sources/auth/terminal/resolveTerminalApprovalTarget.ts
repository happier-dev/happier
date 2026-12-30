import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { buildEstablishedHomeTransportDescriptor, resolveHomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import {
    buildHomeConnectionDescriptorForProfile, getActiveServerUrl, getServerProfileById, getServerProfileConnectionChoice, listServerProfiles,
    resolveServerProfileForPortableIdentity, resolveUniqueServerProfileByUrl, type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { readActiveHomeTransport } from '@/sync/domains/server/serverRuntime';
import { canonicalizeServerUrl, createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { resolveEffectiveServerUrlOverride } from '@/sync/domains/server/url/serverUrlOverridePolicy';
import type { ParsedTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';

type TerminalApprovalTarget = Readonly<{
    endpointUrl: string;
    serverId?: string;
    descriptor?: HomeConnectionDescriptorV1;
    transportOptions?: Parameters<typeof resolveHomeEnrollmentTransport>[1];
    credentials: AuthCredentials | null;
    isCurrent?: () => boolean;
}>;

/**
 * A Home is identified by its stable `serverIdentityId`; hostnames and ports are only
 * routing facts. A daemon pairing on this machine therefore advertises its own loopback
 * address for a Home this device may already know under a different host, so the link's
 * identity — not its URL — selects the signed-in profile.
 *
 * URL comparison survives only for a link that carries no identity at all, and then only
 * across profiles with no pinned identity of their own: an anonymous URL must never unlock
 * an identity-bound Home's credentials.
 */
function findSignedInProfileForTerminalLink(params: Readonly<{
    expectedServerIdentityId: string;
    endpointUrl: string;
}>): ServerProfile | null {
    const expectedServerIdentityId = params.expectedServerIdentityId.trim();
    if (expectedServerIdentityId) {
        const resolution = resolveServerProfileForPortableIdentity(expectedServerIdentityId);
        return resolution.kind === 'resolved' ? resolution.profile : null;
    }
    const targetKey = createServerUrlComparableKey(params.endpointUrl);
    if (!targetKey) return null;
    const matches = listServerProfiles().filter((profile) => (
        !profile.serverIdentityId
        && (
            createServerUrlComparableKey(profile.serverUrl) === targetKey
            || createServerUrlComparableKey(profile.canonicalServerUrl ?? '') === targetKey
            || createServerUrlComparableKey(profile.publicServerUrl ?? '') === targetKey
        )
    ));
    return matches.length === 1 ? matches[0]! : null;
}

/**
 * The saved Home a URL-only link names by identity. Over plain HTTP(S) an address only claims an
 * identity, so this Home is reached at the address this device established for it and the link's
 * address is left alone. A link whose address this device knows as another Home names none.
 */
export function resolveSavedHomeForTerminalLink(parsed: ParsedTerminalConnectUrl): ServerProfile | null {
    const serverIdentityId = parsed.serverIdentityId?.trim();
    if (parsed.homeConnectionDescriptor || !serverIdentityId) return null;
    const resolution = resolveServerProfileForPortableIdentity(serverIdentityId);
    if (resolution.kind !== 'resolved') return null;
    const savedAtAddress = parsed.serverUrl ? resolveUniqueServerProfileByUrl(parsed.serverUrl) : null;
    return savedAtAddress && savedAtAddress.id !== resolution.profile.id ? null : resolution.profile;
}

export async function resolveTerminalApprovalTarget(params: Readonly<{
    parsed: ParsedTerminalConnectUrl;
    allowLoopbackServerOverride: boolean;
    admittedProfile?: ServerProfile;
}>): Promise<TerminalApprovalTarget> {
    const focusedEndpointUrl = canonicalizeServerUrl(getActiveServerUrl());
    const expectedServerIdentityId = params.parsed.serverIdentityId ?? '';
    const suppliedDescriptor = params.parsed.homeConnectionDescriptor;
    const effectiveRequestedEndpointUrl = resolveEffectiveServerUrlOverride({
        requestedServerUrl: params.parsed.serverUrl ?? suppliedDescriptor?.canonicalServerUrl,
        activeServerUrl: focusedEndpointUrl,
        allowLoopbackOverride: params.allowLoopbackServerOverride,
    });
    if (suppliedDescriptor && suppliedDescriptor.homeServerIdentityId !== expectedServerIdentityId) {
        throw new Error('Terminal pairing descriptor identity does not match the link destination');
    }
    const requestedEndpointUrl = effectiveRequestedEndpointUrl
        || focusedEndpointUrl;
    if (!requestedEndpointUrl) throw new Error('Terminal pairing requires an explicit target server');

    const profile = params.admittedProfile ? getServerProfileById(params.admittedProfile.id) : findSignedInProfileForTerminalLink({
        expectedServerIdentityId,
        endpointUrl: requestedEndpointUrl,
    });
    if (params.admittedProfile && (profile?.id !== params.admittedProfile.id
        || profile.serverIdentityId !== params.admittedProfile.serverIdentityId)) throw new Error('Terminal pairing Home changed');
    const establishedEndpointUrl = profile ? profile.canonicalServerUrl ?? profile.serverUrl : requestedEndpointUrl;
    let endpointUrl = effectiveRequestedEndpointUrl || establishedEndpointUrl;
    // A link is discovery advice, not authority to reroute a saved Home's bearer.
    // Known credentials use that profile's published or established transport.
    // Loopback Homes publish no descriptor, so their established connection remains
    // the local-only fallback for identity-bearing URL-only pairing links.
    const publishedDescriptor = profile ? buildHomeConnectionDescriptorForProfile(profile) : null;
    const descriptor = profile
        ? publishedDescriptor
            ?? (profile.serverIdentityId
                ? buildEstablishedHomeTransportDescriptor({
                    canonicalServerUrl: profile.canonicalServerUrl ?? profile.serverUrl,
                    homeServerIdentityId: profile.serverIdentityId,
                })
                : null)
        : suppliedDescriptor;
    if (!profile || !descriptor) {
        return { endpointUrl, ...(descriptor ? { descriptor } : {}), credentials: null };
    }
    const serverId = expectedServerIdentityId.trim();
    const credentials = await TokenStorage.getCredentialsForServerUrl(
        profile.serverUrl,
        serverId ? { serverId } : {},
    );
    const choice = getServerProfileConnectionChoice(profile);
    const isCurrent = () => {
        const current = getServerProfileById(profile.id);
        return current?.id === profile.id && getServerProfileConnectionChoice(current) === choice;
    };
    if (credentials) {
        const readTransport = () => readActiveHomeTransport({
            serverIdentityId: profile.serverIdentityId,
            canonicalServerUrl: establishedEndpointUrl,
        });
        const active = readTransport();
        let targetsEstablishedEndpoint = createServerUrlComparableKey(endpointUrl)
            === createServerUrlComparableKey(establishedEndpointUrl);
        const targetsActiveRuntimeOrigin = Boolean(active?.runtimeOrigin)
            && createServerUrlComparableKey(endpointUrl) === createServerUrlComparableKey(active?.runtimeOrigin ?? '');
        if (!targetsEstablishedEndpoint && !targetsActiveRuntimeOrigin
            && (params.admittedProfile ?? resolveSavedHomeForTerminalLink(params.parsed))?.id === profile.id) {
            endpointUrl = establishedEndpointUrl;
            targetsEstablishedEndpoint = true;
        }
        if (active && (targetsActiveRuntimeOrigin || (!publishedDescriptor && targetsEstablishedEndpoint))) {
            // The connection owner has already authenticated this transport. Borrow it
            // for this one approval even when the same Home's saved descriptor names
            // another origin. A link cannot establish that trust or replace the descriptor.
            return { endpointUrl, serverId, descriptor, credentials, isCurrent: () => {
                const current = readTransport();
                return isCurrent() && current?.runtimeOrigin === active.runtimeOrigin && current?.carrier === active.carrier
                    && current?.homeCarrier === active.homeCarrier;
            }, transportOptions: {
                runtimeOrigin: active.runtimeOrigin,
                runtimeCarrier: active.carrier,
                homeCarrier: active.homeCarrier,
            } };
        }
        if (!targetsEstablishedEndpoint) {
            // Preserve the explicit destination for fresh sign-in, rather than silently
            // approving another endpoint or disclosing a saved bearer to QR advice.
            return { endpointUrl, serverId, credentials: null };
        }
        if (!publishedDescriptor && profile.descriptorProvenance === 'advisory-only') {
            throw new Error('Terminal pairing requires the saved Home\'s verified transport');
        }
    }
    return { endpointUrl, ...(serverId ? { serverId } : {}), descriptor, credentials, isCurrent };
}
