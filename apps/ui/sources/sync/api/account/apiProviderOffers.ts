import {
  PROVIDER_OFFERS_PATH,
  ProviderOffersResponseV1Schema,
  type ProviderOffersQueryV1,
  type PublicProviderOfferV1,
} from '@happier-dev/protocol/plans/providerOffersV1';

import { serverFetch, type ServerFetch } from '@/sync/http/client';

export type ProviderOffersReadResult =
  | Readonly<{ kind: 'ok'; offers: readonly PublicProviderOfferV1[] }>
  /** 404: this server publishes no offers (Cloud plans are off). */
  | Readonly<{ kind: 'unavailable' }>;

/** `GET /v1/provider-offers` for the signed-in Account. */
export async function fetchProviderOffers(
  query: ProviderOffersQueryV1,
  signal?: AbortSignal,
  request: ServerFetch = serverFetch,
): Promise<ProviderOffersReadResult> {
  const search = new URLSearchParams({
    region: query.region,
    platformMode: query.platformMode,
  });
  const response = await request(
    `${PROVIDER_OFFERS_PATH}?${search.toString()}`,
    { method: 'GET', signal },
  );
  if (response.status === 404) return { kind: 'unavailable' };
  if (!response.ok)
    throw new Error(`${PROVIDER_OFFERS_PATH} failed with ${response.status}`);
  return {
    kind: 'ok',
    offers: ProviderOffersResponseV1Schema.parse(await response.json()).offers,
  };
}
