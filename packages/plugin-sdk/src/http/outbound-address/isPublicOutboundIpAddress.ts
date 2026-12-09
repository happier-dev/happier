/** @moduleRealm daemon */
import { isGloballyRoutableAddress, parseIpAddress } from '@happier-dev/cli-common/net/addressPolicy';

/** Check that a resolved IP matches its address family and is globally routable. */
export function isPublicOutboundIpAddress({ address, family }: Readonly<{ address: string; family: number }>): boolean {
    const facts = parseIpAddress(address);
    return facts?.version === family && isGloballyRoutableAddress(facts);
}
