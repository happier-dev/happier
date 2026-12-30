import { forgetSavedHomeCertificateSelection } from '@/hooks/home/useHomeClientCertificate';
import { listServerProfiles, resolveRetainedHomeCertificateAddresses, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { forgetUnusedHomeClientCertificate, readSavedHomeClientCertificateBindingId } from '@/sync/runtime/homeClientCertificates/runtime';

export function resolveSavedHomeCertificateOrigins(profile: ServerProfile | null, fallback = ''): string[] {
    const addresses = profile ? resolveRetainedHomeCertificateAddresses(profile) : [fallback];
    return [...new Set(addresses.map(address => resolveHomeClientCertificateOrigin(address)).filter(origin => origin !== null))];
}

export async function retireUnusedSavedHomeCertificates(
    origins: readonly string[],
    expectedIds?: readonly (string | null)[],
): Promise<void> {
    if (origins.length === 0) return;
    const unchanged = expectedIds && await Promise.all(origins.map(async (origin, index) =>
        expectedIds[index] === await readSavedHomeClientCertificateBindingId(origin)));
    const remaining = new Set(listServerProfiles().flatMap(profile => resolveSavedHomeCertificateOrigins(profile)));
    await Promise.all(origins.filter((origin, index) => !remaining.has(origin) && (!unchanged || unchanged[index])).map(origin => {
        forgetSavedHomeCertificateSelection(origin);
        return forgetUnusedHomeClientCertificate(origin);
    }));
}
