import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { buildHomeConnectionDescriptorForProfile, getServerProfileById, listServerProfiles, resolveAdditionalSavedHomeCertificateAddress } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import {
    commitVerifiedHomeClientCertificate,
    isManagedHomeClientCertificateLocked,
    prepareHomeClientCertificateEndpoint,
    removeHomeClientCertificate,
} from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailureCode, type HomeCertificateChangeFailure, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import { observeHomeAddressReadiness } from './connectHomeAtAddress';

function readHomeForCertificateChange(address: string, operation: 'replace' | 'remove', targetProfileId?: string) {
    const entered = canonicalizeServerUrl(address);
    if (!entered) return null;
    if (!targetProfileId) {
        return listServerProfiles().find(profile => canonicalizeServerUrl(resolveHomeConnectionAddress(profile)) === entered) ?? null;
    }
    const profile = getServerProfileById(targetProfileId);
    if (!profile) return null;
    if (canonicalizeServerUrl(resolveHomeConnectionAddress(profile)) === entered) return profile;
    if (operation === 'remove') {
        const gateway = resolveAdditionalSavedHomeCertificateAddress(profile);
        return gateway && canonicalizeServerUrl(gateway) === entered ? profile : null;
    }
    // Reverse pairing can take an HTTPS endpoint from the selected Home's admitted descriptor.
    const descriptor = buildHomeConnectionDescriptorForProfile(profile);
    return descriptor && descriptor.homeServerIdentityId === profile.serverIdentityId
        && descriptor.endpoints.some(endpoint => endpoint.kind === 'https' && canonicalizeServerUrl(endpoint.url) === entered)
        ? profile : null;
}

export async function removeSavedHomeCertificate(address: string, targetProfileId?: string): Promise<HomeClientCertificateFailure | null> {
    if (!readHomeForCertificateChange(address, 'remove', targetProfileId)) return { code: 'client_certificate_unavailable' };
    if (isManagedHomeClientCertificateLocked(address)) return { code: 'client_certificate_locked' };
    return await removeHomeClientCertificate(address);
}

export async function replaceSavedHomeCertificate(
    address: string,
    attempt: HomeCertificateAttempt,
    signal?: AbortSignal,
    targetProfileId?: string,
): Promise<HomeCertificateChangeFailure | null> {
    const profile = readHomeForCertificateChange(address, 'replace', targetProfileId);
    if (!profile) return { code: 'client_certificate_unavailable' };
    const entered = canonicalizeServerUrl(address);

    try {
        const prepared = await prepareHomeClientCertificateEndpoint(address, attempt, signal);
        if (!prepared) return { code: 'client_certificate_unavailable' };
        try {
            const { readiness, snapshot } = await observeHomeAddressReadiness(entered, signal, prepared);
            if (readiness.status === 'server_unreachable') {
                return readHomeClientCertificateFailureCode(readiness.failure?.code) ?? { code: 'server_unreachable' };
            }
            if (snapshot?.status === 'error') {
                return snapshot.certificateFailure ?? { code: 'server_unreachable' };
            }
            if (readiness.status !== 'ready' || snapshot?.status !== 'ready') {
                return { code: 'server_unreachable' };
            }
            const expectedIdentity = profile.serverIdentityId ?? profile.homeConnectionDescriptor?.homeServerIdentityId;
            const observedIdentity = snapshot.serverIdentityId ?? snapshot.features.capabilities.serverIdentity?.serverIdentityId;
            if (expectedIdentity && expectedIdentity !== observedIdentity) {
                return { code: 'home_identity_mismatch' };
            }
            throwIfAborted(signal);
            if (readHomeForCertificateChange(entered, 'replace', targetProfileId)?.id !== profile.id) {
                return { code: 'client_certificate_unavailable' };
            }
            return await commitVerifiedHomeClientCertificate(entered, attempt);
        } finally {
            await prepared.endpoint.release().catch(() => {
                console.warn('[home-auth] Could not release the certificate verification endpoint');
            });
        }
    } catch (error) {
        if (error instanceof HomeClientCertificateTransportError) return { code: error.code };
        throw error;
    }
}
