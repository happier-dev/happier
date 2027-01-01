import * as React from 'react';
import { t } from '@/text';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { getCachedServerFeaturesSnapshot, subscribeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import {
    areServerProfileIdentifiersEquivalent,
    getActiveServerSnapshot,
    readServerProfileHomeName,
    resolveLinkOnlyHomeDescriptor,
    resolveUniqueServerProfileByUrl,
    resolveServerProfileScopeId,
    resolveServerProfileForPortableIdentity,
    subscribeActiveServer,
    subscribeServerProfiles,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { resolvePreferredShareableServerUrl } from '@/sync/domains/server/url/shareableServerUrl';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { toServerHostDisplay, toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';

export type HomeDisplayProfile = Pick<ServerProfile,
    'id' | 'name' | 'serverUrl' | 'serverIdentityId' | 'canonicalServerUrl' | 'publicServerUrl' | 'personalHomeBootstrapCompleted'
    | 'addressSelection'> & Partial<Pick<ServerProfile, 'descriptorProvenance' | 'homeConnectionDescriptor' | 'source'>>;

/**
 * The address this device shows for a Home: the one it connects at, which honours a Keep of the entered
 * address (`resolveHomeConnectionAddress`), so a screen never names an address the person declined.
 */
export function resolveHomeDisplayAddress(profile: HomeDisplayProfile): string {
    return toServerUrlDisplay(resolveHomeConnectionAddress(profile));
}

/**
 * The address to hand to other devices: the canonical one, which survives a Keep on this device. A
 * canonical address that only works on the Home's own machine (localhost) reaches nobody else, so the
 * address this device connects at stands in for it.
 */
export function resolveHomeSharedAddress(profile: HomeDisplayProfile): string {
    const connection = resolveHomeConnectionAddress(profile);
    return toServerUrlDisplay(resolvePreferredShareableServerUrl({
        canonicalServerUrl: profile.canonicalServerUrl ?? profile.serverUrl,
        activeServerUrl: connection,
    }) ?? connection);
}

/** The address this device connects through when it is not the one shared with other devices, else null. */
export function resolveHomeDeviceOnlyAddress(profile: HomeDisplayProfile): string | null {
    const device = resolveHomeDisplayAddress(profile);
    return device !== resolveHomeSharedAddress(profile) ? device : null;
}

/**
 * The address naming a Home known only by its canonical URL (an error that names the Home a sign-in
 * reached): the address this device uses for it when it is saved here.
 */
export function resolveHomeDisplayAddressForUrl(canonicalServerUrl: string): string {
    const saved = resolveUniqueServerProfileByUrl(canonicalServerUrl, { includeCanonicalServerUrl: true });
    return saved ? resolveHomeDisplayAddress(saved) : toServerUrlDisplay(canonicalServerUrl);
}

/**
 * Where a Home known only from a link is reached: the link's address, or, when the link also leads there directly, what
 * it claims, named as a claim. Null for every other Home.
 */
export function resolveLinkOnlyHomeDisplayAddress(profile: HomeDisplayProfile): string | null {
    const link = resolveLinkOnlyHomeDescriptor(profile);
    if (!link) return null;
    return link.endpoints.every((endpoint) => endpoint.kind === 'https')
        ? toServerUrlDisplay(link.endpoints[0]!.url)
        : t('terminal.linkAddressUnchecked', { address: toServerUrlDisplay(link.canonicalServerUrl) });
}

/**
 * The address of the Home a link leads to, before a sign-in goes there. A Home saved from its own connection, or whose
 * address the person chose, keeps its saved address. Any other is known only from what the link claims, so this is the
 * address that answered, or, for a Home reached directly, the claim named as one.
 */
export function resolveLinkedHomeDisplayAddress(link: Readonly<{
    homeServerIdentityId: string;
    claimedUrl: string;
    /** The HTTPS address that answered; absent for a Home reached directly. */
    contactedUrl?: string;
}>): string {
    const saved = resolveServerProfileForPortableIdentity(link.homeServerIdentityId);
    if (saved.kind === 'resolved' && (saved.profile.descriptorProvenance !== 'advisory-only'
        || (!resolveLinkOnlyHomeDescriptor(saved.profile) && createServerUrlComparableKey(link.claimedUrl)
            === createServerUrlComparableKey(saved.profile.canonicalServerUrl ?? saved.profile.serverUrl)))) return resolveHomeDisplayAddress(saved.profile);
    return link.contactedUrl ? toServerUrlDisplay(link.contactedUrl)
        : t('terminal.linkAddressUnchecked', { address: toServerUrlDisplay(link.claimedUrl) });
}

/**
 * The address for a Home listed by the Account directory: the one this device connects at when the
 * Home is saved here, else the address the directory advertises.
 */
export function resolveDirectoryHomeDisplayAddress(homeServerIdentityId: string, advertisedUrl: string): string {
    const saved = resolveServerProfileForPortableIdentity(homeServerIdentityId);
    return saved.kind === 'resolved' ? resolveHomeDisplayAddress(saved.profile) : toServerUrlDisplay(advertisedUrl);
}

/** A directory label stays absent in storage. Present the saved name or address when it is absent. */
export function resolveDirectoryHomeDisplayLabel(entry: Readonly<{
    homeServerIdentityId: string;
    canonicalServerUrl: string;
    label: string | null;
}>): string {
    if (entry.label !== null) return entry.label;
    const saved = resolveServerProfileForPortableIdentity(entry.homeServerIdentityId);
    return saved.kind === 'resolved'
        ? resolveHomeDisplayName(saved.profile) ?? resolveHomeDisplayAddress(saved.profile)
        : toServerUrlDisplay(entry.canonicalServerUrl);
}

/**
 * How the app names a Home to a person: the name the Home itself publishes (`homePresentation`, set
 * in its Home settings, so every device says the same), else the name this device gave it, else
 * "Personal Home" for this device's Personal Home, else null. It never offers the Home's address as
 * its name; labels for unnamed Homes are resolved by `resolveHomeDisplayLabel`. The published name
 * is read from the Home's last features answer.
 */
export function resolveHomeDisplayName(profile: HomeDisplayProfile | null | undefined): string | null {
    if (!profile) return null;
    const published = getCachedServerFeaturesSnapshot({ serverId: resolveServerProfileScopeId(profile) });
    const publishedName = published?.status === 'ready' ? published.features.homePresentation?.displayName.trim() : '';
    if (publishedName) return publishedName;
    const named = readServerProfileHomeName(profile);
    if (named) return named;
    if (profile.personalHomeBootstrapCompleted === true) return t('personalHome.settings.defaultHomeLabel');
    return null;
}

/**
 * The display name of the Home a portable server identity belongs to (a machine target's Home), or
 * null when this device has no single named profile for it.
 */
export function resolveHomeDisplayNameForServerIdentity(serverIdentityId: string): string | null {
    const resolution = resolveServerProfileForPortableIdentity(serverIdentityId);
    return resolution.kind === 'resolved' ? resolveHomeDisplayName(resolution.profile) : null;
}

/**
 * The visible label of the Home a portable server identity belongs to: its name, "This Home" for the current
 * unnamed Home, or the generic Home word when this device has no single profile for it.
 */
export function resolveHomeDisplayLabelForServerIdentity(serverIdentityId: string): string {
    const resolution = resolveServerProfileForPortableIdentity(serverIdentityId);
    return resolution.kind === 'resolved' ? resolveHomeDisplayLabel(resolution.profile, serverIdentityId) : t('common.homeProductName');
}

/**
 * One visible label for every Home surface: prefer its name, call only the current unnamed Home
 * "This Home", and distinguish unnamed peers by their saved address. Consumers with a current-Home
 * snapshot pass its id; others use the active-Home owner. The nullable name resolver stays separate
 * so naming and rename affordances still know when a Home is unnamed.
 */
export function resolveHomeDisplayLabel(
    profile: HomeDisplayProfile | null | undefined,
    fallbackId: string,
    currentServerId?: string,
): string {
    return resolveHomeLabel(profile, fallbackId, currentServerId, 'title');
}

/** The same Home name for the list heading and its narrow row qualifier. An unnamed peer keeps its saved host and route. */
export function resolveHomeListDisplayLabel(
    profile: HomeDisplayProfile | null | undefined,
    serverId: string,
    currentServerId?: string,
): string {
    return resolveHomeLabel(profile, serverId, currentServerId, 'title', 'compact');
}

/** The same label inside a sentence ("Sign out of this Home"): only the current unnamed Home's words change case. */
export function resolveHomeSentenceLabel(
    profile: HomeDisplayProfile | null | undefined,
    fallbackId: string,
    currentServerId?: string,
): string {
    return resolveHomeLabel(profile, fallbackId, currentServerId, 'sentence');
}

function resolveHomeLabel(
    profile: HomeDisplayProfile | null | undefined,
    fallbackId: string,
    currentServerId: string | undefined,
    form: 'title' | 'sentence',
    addressStyle: 'full' | 'compact' = 'full',
): string {
    const name = resolveHomeDisplayName(profile);
    if (name) return name;
    const currentId = currentServerId ?? getActiveServerSnapshot().serverId;
    const homeId = profile ? resolveServerProfileScopeId(profile) : fallbackId;
    if (profile?.id === currentId || areServerProfileIdentifiersEquivalent(homeId, currentId)) {
        return form === 'sentence' ? t('settingsAccount.thisHome') : t('settingsAccount.thisHomeTitle');
    }
    const link = profile ? resolveLinkOnlyHomeDescriptor(profile) : null;
    const linked = link?.endpoints.find((endpoint) => endpoint.kind === 'https');
    // The sign-in service lists a Home with its address, so that address tells it apart even when the Home is reached
    // directly. A link's own claim never becomes a name.
    const address = linked ? toServerUrlDisplay(linked.url)
        : profile && (!link || profile.source === 'account-directory') ? resolveHomeDisplayAddress(profile) : '';
    return (addressStyle === 'compact' ? address.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '') : address) || t('common.homeProductName');
}

/**
 * A Home named in a sentence about it ("Can't reach Studio"), such as a Home that does not answer: its name, else the
 * host it is reached at. Never its whole address and never "This Home", which reads wrong mid-sentence. `serverUrl`
 * names a Home this device has not saved.
 */
export function resolveHomeNameOrHost(profile: HomeDisplayProfile | null | undefined, serverUrl?: string): string {
    const name = resolveHomeDisplayName(profile);
    if (name) return name;
    const address = profile ? resolveHomeConnectionAddress(profile) : serverUrl;
    return (address ? toServerHostDisplay(address) : '') || t('common.homeProductName');
}

/** The resolved names of a mounted surface's relay rows, with stable identity across unrelated changes. */
export function useHomeDisplayNamesForRelayUrls(relayUrls: readonly string[]): Readonly<Record<string, string | null>> {
    const hasRelays = relayUrls.length > 0;
    const subscribe = React.useCallback((listener: () => void) => {
        if (!hasRelays) return () => {};
        const unsubscribeFeatures = subscribeServerFeaturesSnapshot(listener);
        const unsubscribeProfiles = subscribeServerProfiles(listener);
        return () => {
            unsubscribeFeatures();
            unsubscribeProfiles();
        };
    }, [hasRelays]);
    const getSnapshot = React.useMemo(() => {
        let names: Readonly<Record<string, string | null>> | undefined;
        return () => {
            names = retainDeep(names, Object.fromEntries(relayUrls.map(url => [url, resolveHomeDisplayNameForRelayUrl(url)])));
            return names;
        };
    }, [relayUrls]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const subscribeCachedHomeFeatures = (listener: () => void) => subscribeServerFeaturesSnapshot(listener, []);

/** `resolveHomeDisplayName` for a mounted surface; null while the Home has no name. */
export function useHomeDisplayName(profile: HomeDisplayProfile | null | undefined): string | null {
    const getName = React.useCallback(() => resolveHomeDisplayName(profile), [profile]);
    return React.useSyncExternalStore(subscribeCachedHomeFeatures, getName, getName);
}

/** Mounted Home labels observe only their resolved text, so unrelated feature changes stay local. */
export function useHomeDisplayLabel(profile: HomeDisplayProfile | null | undefined): string {
    const getLabel = React.useCallback(() => resolveHomeDisplayLabel(profile, ''), [profile]);
    return React.useSyncExternalStore(subscribeHomeDisplayLabel, getLabel, getLabel);
}

/** The same label inside a mounted surface's sentence ("Sign in to this Home with it"). */
export function useHomeSentenceLabel(profile: HomeDisplayProfile | null | undefined): string {
    const getLabel = React.useCallback(() => resolveHomeSentenceLabel(profile, ''), [profile]);
    return React.useSyncExternalStore(subscribeHomeDisplayLabel, getLabel, getLabel);
}

function subscribeHomeDisplayLabel(listener: () => void): () => void {
    const unsubscribeFeatures = subscribeCachedHomeFeatures(listener);
    const unsubscribeActive = subscribeActiveServer(listener);
    return () => {
        unsubscribeFeatures();
        unsubscribeActive();
    };
}

/**
 * The display name of the saved Home at a relay address, or `null` when it has none — including
 * when two saved Homes share the address (the canonical URL resolver never guesses, A13-05).
 */
export function resolveHomeDisplayNameForRelayUrl(relayUrl: string): string | null {
    return resolveHomeDisplayName(resolveUniqueServerProfileByUrl(relayUrl));
}

/** The saved Home's label in a relay comparison, or null when the address has no unique profile. */
export function resolveHomeDisplayLabelForRelayUrl(relayUrl: string): string | null {
    const profile = resolveUniqueServerProfileByUrl(relayUrl);
    return profile ? resolveHomeDisplayLabel(profile, profile.id) : null;
}
