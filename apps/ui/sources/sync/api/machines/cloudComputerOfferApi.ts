import { BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1, CloudComputerOfferV1Schema, type CloudComputerOfferV1, type HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { inspectUiDeploymentBrokerCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

/** `encrypted`: the Account's storage is encrypted. */
export type CloudComputerOffer = CloudComputerOfferV1 & Readonly<{ encrypted: boolean }>;

const NO_OFFER: CloudComputerOffer = Object.freeze({ sizes: [], sources: [], encrypted: false });

/** The Home's unfiltered provider order for scheduling a Broker rental. */
export async function readWorkflowCloudComputerOffer(request: ServerFetch, signal?: AbortSignal): Promise<CloudComputerOfferV1> {
    const response = await request(BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1, { method: 'GET', signal });
    if (response.status === 404) return { sizes: [], sources: [] };
    if (!response.ok) throw Object.assign(new Error('admission_unavailable'), { code: 'admission_unavailable' });
    return CloudComputerOfferV1Schema.parse(await response.json());
}

/** The first compatible provider decides whether this size uses the Broker rental path. */
export function selectWorkflowBrokerRentalProviders(offer: CloudComputerOfferV1, size: HomeComputeSizeV1) {
    const providers = offer.providers?.filter(provider => provider.sizes?.includes(size));
    return providers?.[0]?.entryDigest ? providers : undefined;
}

export function fetchWorkflowCloudComputerOffer(scope: ServerAccountScope, signal: AbortSignal): Promise<CloudComputerOfferV1> {
    return runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch, signal },
        authority => readWorkflowCloudComputerOffer(authority.request, signal));
}

/** What this Account can start on this Home without a provider account of its own. A Home without the offer has none. */
export async function fetchCloudComputerOffer(scope: ServerAccountScope, signal?: AbortSignal, existingManagedId?: string): Promise<CloudComputerOffer> {
    return runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch, ...(signal ? { signal } : {}) }, async authority => {
        const path = existingManagedId ? `${BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1}&existingManagedId=${encodeURIComponent(existingManagedId)}&existingStartRefusal=1`
            : `${BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1}&sizePolicyRefusals=1&teamFundingRefusals=1`;
        const response = await authority.request(path, { method: 'GET', signal });
        if (response.status === 404) return NO_OFFER;
        if (!response.ok) throw new Error(`${path} answered ${response.status}`);
        const offer = CloudComputerOfferV1Schema.parse(await response.json());
        if (offer.sources.length === 0 && !offer.sizePolicyRefusals?.length) return { ...offer, encrypted: false };
        const { mode } = await fetchAccountEncryptionMode(authority.context.credentials ?? { token: authority.context.token },
            { request: authority.request, ...(authority.readTransport ? { readTransport: authority.readTransport } : {}), ...(signal ? { signal } : {}) });
        const encrypted = mode !== 'plain';
        if (!offer.providers?.some(provider => provider.entryDigest)) return { ...offer, encrypted };
        const custody = inspectUiDeploymentBrokerCustody({
            homeId: resolvePortableServerIdentityForRoutingId(authority.context.targetServerId),
            endpointUrl: authority.context.targetServerUrl,
        });
        const canSignBrokerStart = custody.kind === 'bound' && Boolean(custody.pin.rentalReceiptPublicKey);
        if (encrypted && canSignBrokerStart) return { ...offer, encrypted };
        const providers = offer.providers.filter(provider => !provider.entryDigest
            || (!encrypted && canSignBrokerStart && typeof provider.signedTerms?.entry.settings.rentalTeamId === 'string'));
        const directSizes = new Set(providers.filter(provider => !provider.entryDigest).flatMap(provider => provider.sizes ?? []));
        const sizes = offer.sizes.filter(size => directSizes.has(size));
        const sources = offer.sources.map(source => {
            if (canSignBrokerStart || !source.team || !source.directTeamProviderSizes?.length) return source;
            const brokerSizes = offer.providers?.filter(({ signedTerms }) => signedTerms?.entry.settings.rentalTeamId === source.team?.id)
                .flatMap(provider => provider.sizes ?? []) ?? [];
            return { ...source, directTeamProviderSizes: source.directTeamProviderSizes.filter(size => !brokerSizes.includes(size)) };
        });
        const hasTeamStart = sources.some(source => source.directTeamProviderSizes?.length);
        if (sizes.length || hasTeamStart || !encrypted) return { ...offer, sizes, sources, providers, encrypted };
        return { ...offer, sources, encrypted, encryptedStartReady: false };
    });
}
