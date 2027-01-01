import { t } from '@/text';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesSnapshotCache';
import {
    areServerProfileIdentifiersEquivalent,
    getActiveServerSnapshot,
    readServerProfileHomeName,
    resolveLinkOnlyHomeDescriptor,
    resolveServerProfileScopeId,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';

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

export function resolveHomeLabel(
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
