import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { assessProviderEndpoint } from '@happier-dev/protocol/providers/safety/url';

import { resolveUrlConnectionIdentity } from '@/network/urlConnectionIdentity';
import { awaitWithinProviderOperation } from '@/providers/operationLifetime';
import { resolveProviderAddresses } from '@/providers/registry/dnsEvidence';
import type { ProviderSpawnAuthorization } from '@/providers/spawn/resolve';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';

import type { BackgroundTaskBrokerRequest } from './backgroundTaskRequest';
import { createProviderConnectionHttpTransport, type RequestCredentialLease } from './providerConnectionHttpTransport';
import { sanitizeProviderBrokerRequestV1 } from './requestPolicyV1';

export function bindExternalBackgroundTaskBrokerRequest(input: Readonly<{
  authorization: Extract<ProviderSpawnAuthorization, { deployment: { kind: 'external' } }>;
  signal?: AbortSignal;
  isCurrent(): boolean;
  acquireRequestCredential(signal: AbortSignal): Promise<RequestCredentialLease>;
}>): BackgroundTaskBrokerRequest {
  return async (path, init) => {
    const { authorization } = input;
    const signal = AbortSignal.any([...(input.signal ? [input.signal] : []), ...(init.signal ? [init.signal] : [])]);
    signal.throwIfAborted();
    const context = { connectionId: authorization.ticket.connectionId, machineId: authorization.ticket.machineId };
    if (!input.isCurrent() || !authorization.authorizeDestination) throw createProviderErrorV1('provider_authorization_changed', context);
    const { endpoint } = authorization.binding;
    const url = new URL(endpoint.normalizedUrl);
    const addresses = await awaitWithinProviderOperation(resolveProviderAddresses(resolveUrlConnectionIdentity(url.hostname).hostname), {
      signal, wallDeadlineAtMs: Infinity,
    });
    const destination = assessProviderEndpoint(endpoint.normalizedUrl, { resolvedAddresses: addresses, privateNetworkConfirmed: true });
    const admitted = authorization.authorizeDestination(destination);
    if (!admitted.ok) throw admitted.error;
    const request = sanitizeProviderBrokerRequestV1({ method: 'POST', pathAndQuery: path,
      headers: Object.fromEntries(new Headers(init.headers)), body: Buffer.from(String(init.body)), signal });
    if (!request) throw createProviderErrorV1('provider_incompatible_with_agent', context);
    const transport = await createProviderConnectionHttpTransport().open({
      applicationEndpointTemplateId: endpoint.endpointTemplateId,
      // OpenAI's configured base already carries its own version path. Anthropic
      // configuration also accepts a bare origin in front of `/v1/messages`.
      applicationBaseUrl: new URL(endpoint.protocol === 'anthropic' && !url.pathname.replace(/\/$/u, '').endsWith('/v1') ? '/' : '/v1', url).href,
      endpoint: { ...endpoint, resolvedAddresses: destination.resolvedAddresses },
      signal, isCurrent: async () => input.isCurrent(),
      acquireRequestCredential: (requestSignal = signal) => input.acquireRequestCredential(requestSignal),
    });
    if (!transport) throw createProviderErrorV1('provider_authorization_changed', context);
    const response = await transport.access.request(request).catch(error => {
      transport.cleanup?.();
      throw error;
    });
    if (response.status === 204 || response.status === 205 || response.status === 304) {
      await response.body?.cancel().catch(() => undefined);
      transport.cleanup?.();
      return new Response(null, { status: response.status, headers: response.headers });
    }
    const reader = response.body?.getReader();
    if (!reader) {
      transport.cleanup?.();
      return new Response(null, { status: response.status, headers: response.headers });
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      reader.releaseLock();
      transport.cleanup?.();
    };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const part = await reader.read();
          if (!part.done) { controller.enqueue(part.value); return; }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
        release();
      },
      async cancel(reason) {
        try { await reader.cancel(reason); } finally { release(); }
      },
    });
    return new Response(body, { status: response.status, headers: response.headers });
  };
}

export function createHeaderlessBackgroundTaskCredentialLease(): RequestCredentialLease {
  return createProviderRedactionLease({ values: [] });
}
