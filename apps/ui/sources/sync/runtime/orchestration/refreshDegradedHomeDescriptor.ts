import { readHomeAccountDepartures, readObservedHomeCredential } from './homeAccountChange';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    getServerProfileById, reconcileServerProfileHomeConnectionDescriptor, type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { observeAuthenticatedServerFeaturesFresh, probeServerFeaturesAtUrl } from '@/sync/api/capabilities/serverFeaturesClient';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { prepareHomeClientCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';

/** A transient native degradation is not authority to restart or retire a pinned carrier. */
export async function refreshDegradedHomeDescriptor(profile: ServerProfile, credentials: AuthCredentials): Promise<boolean> {
    const departures = readHomeAccountDepartures(profile.id);
    const readCredential = () => readHomeAccountDepartures(profile.id) === departures
        ? readObservedHomeCredential(profile.id, credentials) : null;
    const descriptor = profile.homeConnectionDescriptor;
    const https = descriptor?.endpoints.find(endpoint => endpoint.kind === 'https');
    if (!descriptor || !https) return false;
    const certificateEndpoint = await prepareHomeClientCertificateEndpoint(https.url, null);
    const transportCertificate = certificateEndpoint ? { certificateEndpoint } : {};
    try {
        // Prove the declared endpoint's Home before sending its scoped credential.
        const identity = await probeServerFeaturesAtUrl(descriptor.canonicalServerUrl, {
            runtimeOrigin: https.url, serverId: profile.id, force: true,
            ...transportCertificate,
        });
        if (identity.status !== 'ready' || identity.serverIdentityId !== descriptor.homeServerIdentityId) return false;
        const currentCredentials = readCredential();
        if (!currentCredentials) return false;
        // The reusable feature cache can still be waiting on the degraded Iroh lease.
        const observed = await observeAuthenticatedServerFeaturesFresh({
            request: createServerFetchAtEndpoint({
                endpointUrl: descriptor.canonicalServerUrl, runtimeOrigin: https.url,
                credentials: currentCredentials, serverId: profile.id, ...transportCertificate,
            }),
        });
        if (!readCredential() || observed.status !== 'ready' || observed.serverIdentityId !== descriptor.homeServerIdentityId
            || !observed.features.homeConnectionDescriptor) return false;
        await reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: descriptor.canonicalServerUrl,
            observedServerIdentityId: observed.serverIdentityId,
            descriptor: observed.features.homeConnectionDescriptor,
            observation: 'exact',
        });
        return readCredential() !== null && (getServerProfileById(profile.id)?.homeConnectionDescriptor?.revision ?? 0) > descriptor.revision;
    } finally {
        await certificateEndpoint?.endpoint.release();
    }
}
