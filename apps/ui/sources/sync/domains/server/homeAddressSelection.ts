import { isHomeApplicationTransportDowngrade } from '@happier-dev/protocol/auth/homeApplicationOriginV1';

import { canonicalizeServerUrl, createServerUrlComparableKey } from './url/serverUrlCanonical';

/** Device-local routing selection, bound to the Home identity that answered. */
export type HomeAddressSelection = Readonly<{
    serverIdentityId: string;
    enteredUrl: string;
    canonicalServerUrl: string;
    useCanonical: boolean;
    selectedBy?: 'person' | 'automatic';
}>;

type AddressableHome = Readonly<{
    serverUrl: string;
    canonicalServerUrl?: string | null;
    serverIdentityId?: string | null;
    addressSelection?: HomeAddressSelection;
}>;

export function parseHomeAddressSelection(value: unknown): HomeAddressSelection | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    const enteredUrl = typeof record.enteredUrl === 'string' ? canonicalizeServerUrl(record.enteredUrl) : '';
    const canonicalServerUrl = typeof record.canonicalServerUrl === 'string' ? canonicalizeServerUrl(record.canonicalServerUrl) : '';
    if (typeof record.serverIdentityId !== 'string' || !record.serverIdentityId.trim()
        || !enteredUrl || !canonicalServerUrl || typeof record.useCanonical !== 'boolean') return undefined;
    const { selectedBy } = record;
    return {
        serverIdentityId: record.serverIdentityId.trim(), enteredUrl, canonicalServerUrl, useCanonical: record.useCanonical,
        ...(selectedBy === 'person' || selectedBy === 'automatic' ? { selectedBy } : {}),
    };
}

export function readHomeAddressSelection(
    profile: AddressableHome,
    canonicalServerUrl = profile.canonicalServerUrl ?? profile.serverUrl,
): HomeAddressSelection | undefined {
    const selection = profile.addressSelection;
    return selection && selection.serverIdentityId === profile.serverIdentityId
        && selection.canonicalServerUrl === canonicalServerUrl
        ? selection : undefined;
}

/** All URL-addressed consumers share this choice; signed audiences remain canonical. */
export function resolveHomeConnectionAddress(profile: AddressableHome): string {
    const selection = readHomeAddressSelection(profile);
    return selection && !selection.useCanonical ? selection.enteredUrl : profile.serverUrl;
}

export function isSelectedHomeConnectionAddress(profile: AddressableHome, address: string): boolean {
    return createServerUrlComparableKey(resolveHomeConnectionAddress(profile)) === createServerUrlComparableKey(address);
}

/** A supplied address cannot replace a known HTTPS route. The device's chosen route is already authorized. */
export function resolveHttpsHomeAddressForUnselectedHttp(profile: AddressableHome, offeredAddress: string): string | null {
    if (isSelectedHomeConnectionAddress(profile, offeredAddress)) return null;
    const canonicalAddress = profile.canonicalServerUrl ?? profile.serverUrl;
    if (isHomeApplicationTransportDowngrade(canonicalAddress, offeredAddress)) return canonicalAddress;
    const currentAddress = resolveHomeConnectionAddress(profile);
    return isHomeApplicationTransportDowngrade(currentAddress, offeredAddress) ? currentAddress : null;
}

/** The entered address remains a local reference even after the canonical choice. */
export function resolveRetainedHomeAddresses(profile: AddressableHome): readonly string[] {
    const selection = readHomeAddressSelection(profile);
    if (!selection) return [profile.serverUrl];
    if (!selection.useCanonical || selection.enteredUrl === profile.serverUrl) return [selection.enteredUrl];
    return [profile.serverUrl, selection.enteredUrl];
}
