import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
  ProviderBrokerActionOpenRequestV3Schema, ProviderBrokerActionOpenResponseV3Schema,
  ProviderBrokerWatcherOpenRequestV1Schema, ProviderBrokerWatcherOpenResponseV1Schema,
  ProviderBrokerWatcherRefreshRequestV1Schema, ProviderBrokerWatcherRefreshResponseV1Schema,
  type ProviderBrokerActionOpenRequestV3, type ProviderBrokerActionOpenResponseV3,
  type ProviderBrokerWatcherOpenRequestV1, type ProviderBrokerWatcherOpenResponseV1,
  type ProviderBrokerWatcherRefreshRequestV1, type ProviderBrokerWatcherRefreshResponseV1,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import axios from '@/api/client/credentialAxios';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1, ProviderBrokerOpenRequestV1Schema, ProviderBrokerOpenResponseV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { ProviderBrokerOpenRequestV1, ProviderBrokerOpenResponseV1 } from '@happier-dev/protocol';

import { resolveServerHttpBaseUrl } from './serverHttpBaseUrl';

type BrokerOpenInput = Readonly<{ token: string; serverBaseUrl?: string; signal?: AbortSignal }>;
type AuthorizeBrokerOpen = (request: Readonly<{ method: 'POST'; path: string; body: ProviderBrokerOpenRequestV1 }>,
  signal?: AbortSignal) => Promise<Readonly<Record<string, string>> | null>;
type WatcherRequest = ProviderBrokerWatcherOpenRequestV1 | ProviderBrokerWatcherRefreshRequestV1;
type WatcherResponse = ProviderBrokerWatcherOpenResponseV1 | ProviderBrokerWatcherRefreshResponseV1;

export function openTeamCredentialProviderBroker(input: BrokerOpenInput & Readonly<{ request: ProviderBrokerActionOpenRequestV3; requestHeaders?: Readonly<Record<string, string>> }>): Promise<ProviderBrokerActionOpenResponseV3>;
export function openTeamCredentialProviderBroker(input: BrokerOpenInput & Readonly<{ request: WatcherRequest; requestHeaders: Readonly<Record<string, string>> }>): Promise<WatcherResponse>;
export function openTeamCredentialProviderBroker(input: BrokerOpenInput & Readonly<{ request: ProviderBrokerOpenRequestV1; authorizeRequest?: AuthorizeBrokerOpen }>): Promise<ProviderBrokerOpenResponseV1>;

/** Narrow typed HTTP boundary for opening one exact Provider broker authority. */
export async function openTeamCredentialProviderBroker(input: Readonly<{
  token: string;
  requestHeaders?: Readonly<Record<string, string>>;
  request: ProviderBrokerOpenRequestV1 | ProviderBrokerActionOpenRequestV3 | WatcherRequest;
  serverBaseUrl?: string;
  signal?: AbortSignal;
  authorizeRequest?: AuthorizeBrokerOpen;
}>): Promise<ProviderBrokerOpenResponseV1 | ProviderBrokerActionOpenResponseV3 | WatcherResponse> {
  input.signal?.throwIfAborted();
  const action = input.request.v === 3;
  const watcher = 'scope' in input.request;
  const watcherRefresh = watcher && 'refreshAuthority' in input.request;
  const publisherProof = watcher ? input.requestHeaders?.[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1] : undefined;
  if (watcher && !publisherProof) throw new Error('Signed Event watcher authority is required');
  const serverBaseUrl = (input.serverBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const body = watcherRefresh ? ProviderBrokerWatcherRefreshRequestV1Schema.parse(input.request)
    : watcher ? ProviderBrokerWatcherOpenRequestV1Schema.parse(input.request)
    : action ? ProviderBrokerActionOpenRequestV3Schema.parse(input.request) : ProviderBrokerOpenRequestV1Schema.parse(input.request);
  const signedHeaders = input.authorizeRequest && 'consumer' in body && body.v === 1
    ? await input.authorizeRequest({ method: 'POST', path: PROVIDER_BROKER_OPEN_HTTP_PATH_V1, body }, input.signal)
    : undefined;
  if (input.authorizeRequest && !signedHeaders) throw new Error('Signed Session broker authority is required');
  const responseSchema = watcherRefresh ? ProviderBrokerWatcherRefreshResponseV1Schema
    : watcher ? ProviderBrokerWatcherOpenResponseV1Schema
    : action ? ProviderBrokerActionOpenResponseV3Schema : ProviderBrokerOpenResponseV1Schema;
  try {
    const response = await axios.post(
      `${serverBaseUrl}${PROVIDER_BROKER_OPEN_HTTP_PATH_V1}`,
      body,
      {
        headers: { ...(signedHeaders ?? (action ? input.requestHeaders : { Authorization: `Bearer ${input.token}`,
          ...(publisherProof ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherProof } : {}) })), 'Content-Type': 'application/json' },
        ...(watcher || signedHeaders ? { maxRedirects: 0 } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      },
    );
    return answerReader(responseSchema).parse(response.data);
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 403) {
      const refusal = answerReader(responseSchema).safeParse(error.response.data);
      if (refusal.success && !refusal.data.ok) return refusal.data;
    }
    throw error;
  }
}
