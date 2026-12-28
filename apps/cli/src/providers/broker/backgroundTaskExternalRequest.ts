import { createProviderErrorV1, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { formatProviderRequestRoutingV1 } from '@happier-dev/protocol/providers/requestRoutingV1';
import { resolveProviderDispatchEndpoint } from '@/providers/registry/dnsEvidence';
import type { ProviderSpawnAuthorization } from '@/providers/spawn/resolve';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { tryParseJsonRecord } from '@/utils/tryParseJsonRecord';

import type { BackgroundTaskBrokerRequest } from './backgroundTaskRequest';
import { ProviderBrokerApplicationFailureError } from './providerBrokerApplicationFailure';
import { createProviderConnectionHttpTransport, type RequestCredentialLease } from './providerConnectionHttpTransport';
import { sanitizeProviderBrokerRequestV1 } from './requestPolicyV1';

export function bindExternalBackgroundTaskBrokerRequest(input: Readonly<{
  authorization: Extract<ProviderSpawnAuthorization, { deployment: { kind: 'external' } }>;
  signal?: AbortSignal;
  isCurrent(): boolean;
  readUnavailable?(): ProviderErrorV1 | null;
  acquireRequestCredential(signal: AbortSignal): Promise<RequestCredentialLease>;
}>): BackgroundTaskBrokerRequest {
  const { authorization } = input;
  const { requestRoutingFormat, modelSettings } = authorization.binding;
  const routing = requestRoutingFormat ? formatProviderRequestRoutingV1(requestRoutingFormat, modelSettings?.requestRouting) : undefined;
  return async (path, init) => {
    const signal = AbortSignal.any([...(input.signal ? [input.signal] : []), ...(init.signal ? [init.signal] : [])]);
    signal.throwIfAborted();
    const context = { connectionId: authorization.ticket.connectionId, machineId: authorization.ticket.machineId };
    const requireCurrent = () => {
      if (!input.isCurrent()) {
        // The App reads only the refusal's code: a stopping computer answers with the same one as a managed Provider.
        if (input.readUnavailable?.()) {
          throw new ProviderBrokerApplicationFailureError({ ok: false, reasonCode: 'execution_run_authority_unavailable' });
        }
        throw createProviderErrorV1('provider_authorization_changed', context);
      }
      return true;
    };
    requireCurrent();
    if (!authorization.authorizeDestination) throw createProviderErrorV1('provider_authorization_changed', context);
    const { endpoint } = authorization.binding;
    const url = new URL(endpoint.normalizedUrl);
    const destination = await resolveProviderDispatchEndpoint(endpoint.normalizedUrl, {
      signal, wallDeadlineAtMs: Infinity,
    });
    const admitted = authorization.authorizeDestination(destination);
    if (!admitted.ok) throw admitted.error;
    let requestBody = String(init.body);
    if (routing) {
      const generation = tryParseJsonRecord(requestBody);
      if (!generation) throw createProviderErrorV1('provider_incompatible_with_agent', context);
      requestBody = JSON.stringify({ ...generation, ...routing });
    }
    const request = sanitizeProviderBrokerRequestV1({ method: 'POST', pathAndQuery: path,
      headers: Object.fromEntries(new Headers(init.headers)), body: Buffer.from(requestBody), signal });
    if (!request) throw createProviderErrorV1('provider_incompatible_with_agent', context);
    const transport = await createProviderConnectionHttpTransport().open({
      applicationEndpointTemplateId: endpoint.endpointTemplateId,
      // OpenAI's configured base already carries its own version path. Anthropic
      // configuration also accepts a bare origin in front of `/v1/messages`.
      applicationBaseUrl: new URL(endpoint.protocol === 'anthropic' && !url.pathname.replace(/\/$/u, '').endsWith('/v1') ? '/' : '/v1', url).href,
      endpoint: { ...endpoint, resolvedAddresses: destination.resolvedAddresses },
      signal, isCurrent: async () => requireCurrent(),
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
