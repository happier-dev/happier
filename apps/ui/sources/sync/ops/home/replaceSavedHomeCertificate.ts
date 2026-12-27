import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { listServerProfiles } from '@/sync/domains/server/serverProfiles';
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

function readHomeForCertificateChange(address: string) {
    const entered = canonicalizeServerUrl(address);
    if (!entered) return null;
    return listServerProfiles().find(profile => canonicalizeServerUrl(resolveHomeConnectionAddress(profile)) === entered) ?? null;
}

export async function removeSavedHomeCertificate(address: string): Promise<HomeClientCertificateFailure | null> {
    if (!readHomeForCertificateChange(address)) return { code: 'client_certificate_unavailable' };
    if (isManagedHomeClientCertificateLocked(address)) return { code: 'client_certificate_locked' };
    return await removeHomeClientCertificate(address);
}

export async function replaceSavedHomeCertificate(
    address: string,
    attempt: HomeCertificateAttempt,
    signal?: AbortSignal,
): Promise<HomeCertificateChangeFailure | null> {
    const profile = readHomeForCertificateChange(address);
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
            if (readHomeForCertificateChange(entered)?.id !== profile.id) {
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
