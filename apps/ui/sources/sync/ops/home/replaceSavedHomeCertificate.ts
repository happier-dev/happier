import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl, resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { retrySessionListQueryHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import {
    commitVerifiedHomeClientCertificate,
    isHomeClientCertificateConnected,
    isManagedHomeClientCertificateLocked,
    prepareHomeClientCertificateEndpoint,
    removeHomeClientCertificate,
} from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailureCode, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { observeHomeAddressReadiness } from './connectHomeAtAddress';

function readHomeForCertificateChange(address: string) {
    const entered = canonicalizeServerUrl(address);
    if (!entered) return null;
    return listServerProfiles().find(profile => canonicalizeServerUrl(resolveHomeConnectionAddress(profile)) === entered) ?? null;
}

/** Homes that couldn't open with the old certificate hold no connection that its replacement would renew. */
function retryHomesBehind(address: string): void {
    const origin = resolveHomeClientCertificateOrigin(address);
    for (const profile of listServerProfiles()) {
        if (resolveHomeClientCertificateOrigin(resolveHomeConnectionAddress(profile)) !== origin) continue;
        fireAndForget(retrySessionListQueryHome(profile.id), { tag: 'replaceSavedHomeCertificate.retry' });
    }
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
): Promise<HomeClientCertificateFailure | null> {
    const profile = readHomeForCertificateChange(address);
    if (!profile) return { code: 'client_certificate_unavailable' };
    const entered = canonicalizeServerUrl(address);
    const wasConnected = isHomeClientCertificateConnected(address);

    try {
        const prepared = await prepareHomeClientCertificateEndpoint(address, attempt, signal);
        if (!prepared) return { code: 'client_certificate_unavailable' };
        try {
            const { readiness, snapshot } = await observeHomeAddressReadiness(entered, signal, prepared);
            if (readiness.status === 'server_unreachable') {
                return readHomeClientCertificateFailureCode(readiness.failure?.code) ?? { code: 'client_certificate_unavailable' };
            }
            if (snapshot?.status === 'error') {
                return snapshot.certificateFailure ?? { code: 'client_certificate_unavailable' };
            }
            if (readiness.status !== 'ready' || snapshot?.status !== 'ready') {
                return { code: 'client_certificate_unavailable' };
            }
            const expectedIdentity = profile.serverIdentityId ?? profile.homeConnectionDescriptor?.homeServerIdentityId;
            const observedIdentity = snapshot.serverIdentityId ?? snapshot.features.capabilities.serverIdentity?.serverIdentityId;
            if (expectedIdentity && expectedIdentity !== observedIdentity) {
                return { code: 'client_certificate_unavailable' };
            }
            throwIfAborted(signal);
            if (readHomeForCertificateChange(entered)?.id !== profile.id) {
                return { code: 'client_certificate_unavailable' };
            }
            const failure = await commitVerifiedHomeClientCertificate(entered, attempt);
            if (!failure && !wasConnected) retryHomesBehind(entered);
            return failure;
        } finally {
            await prepared.endpoint.release();
        }
    } catch (error) {
        if (error instanceof HomeClientCertificateTransportError) return { code: error.code };
        throw error;
    }
}
