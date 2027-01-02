import type { ProviderEndpointTemplateV1, QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol';
import type { QualifiedConnectedAccountRequestAuthUseV1 } from '@happier-dev/protocol/connect/connectedAccountRequestAuth';
import { normalizeProviderEndpointUrlSyntax } from '@happier-dev/protocol/providers/safety/url';

import { scopeConnectedAccountPurposeBindingLease, type ConnectedAccountPurposeBindingLease } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { ConnectedAccountRequestAuthService, ProviderRequestAuthAttribution } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { projectRequestAuthQueryParameters } from '@/daemon/connectedServices/requestAuth/parseHttpHeadersRequestAuthMaterial';
import { resolveProviderAddresses } from '@/providers/registry/dnsEvidence';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';

import { readProviderLimitFailure } from './providerLimitFailure';
import { createProviderConnectionHttpTransport, type ProviderConnectionHttpTransport } from './providerConnectionHttpTransport';

// Keep this Provider credential verdict in sync with lease_transport.go.
const rejectedCredentialCode = /^(?:(?:invalid|expired|revoked)_(?:api_key|token|credentials?)|(?:api_key|token|credentials?)_(?:invalid|expired|revoked))$/iu;
const rejectedCredentialMessage = /\b(?:(?:invalid|expired|revoked) (?:api key|token|credentials?)(?: provided)?|(?:api key|token|credentials?) (?:(?:has|have) been |is |are )?(?:invalid|expired|revoked))\s*(?:$|[.!,:;])/iu;

function explicitlyRejectsCredential(data: unknown): boolean {
  if (typeof data !== 'object' || !data || !('error' in data)) return false;
  const error = data.error;
  if (typeof error !== 'object' || !error) return false;
  return ('code' in error && typeof error.code === 'string' && rejectedCredentialCode.test(error.code.trim()))
    || ('type' in error && typeof error.type === 'string' && rejectedCredentialCode.test(error.type.trim()))
    || ('message' in error && typeof error.message === 'string' && rejectedCredentialMessage.test(error.message));
}

/** Adapts one admitted Account-purpose binding to the shared pinned HTTP transport. */
export async function openConnectedAccountProviderTransport(input: Readonly<{
  endpoint: Pick<ProviderEndpointTemplateV1, 'id' | 'protocol' | 'baseUrl' | 'publicHeaders'>;
  purpose: QualifiedConnectedAccountPurposeV1;
  materialization: QualifiedConnectedAccountRequestAuthUseV1['materialization'];
  bindingLease: ConnectedAccountPurposeBindingLease;
  parentSessionId?: string;
  runId?: string;
  replayOwnedPoolRefusals?: boolean;
  requestAuth: Pick<ConnectedAccountRequestAuthService, 'lookupRequestAuth' | 'refreshAfterAuthFailure' | 'reportQuotaFailure' | 'beginProviderRequest'>;
  signal: AbortSignal;
  isCurrent(signal?: AbortSignal): Promise<boolean>;
  resolveAddresses?: typeof resolveProviderAddresses;
  transport?: ProviderConnectionHttpTransport;
}>) {
  const { endpoint, materialization, bindingLease, purpose } = input;
  if (!endpoint.baseUrl) return null;
  const { normalizedUrl } = normalizeProviderEndpointUrlSyntax(endpoint.baseUrl);
  const upstream = new URL(normalizedUrl);
  if (upstream.origin !== materialization.origin) return null;
  const addresses = await (input.resolveAddresses ?? resolveProviderAddresses)(upstream.hostname);
  input.signal.throwIfAborted();
  if (!addresses.length) return null;
  const http = input.transport ?? createProviderConnectionHttpTransport();
  const consumerBase = new URL(endpoint.protocol === 'anthropic' ? '/' : '/v1', upstream);
  return http.open({
    applicationEndpointTemplateId: endpoint.id,
    applicationBaseUrl: consumerBase.href,
    endpoint: { normalizedUrl, publicHeaders: endpoint.publicHeaders ?? {}, resolvedAddresses: addresses },
    signal: input.signal,
    isCurrent: input.isCurrent,
    acquireRequestCredential: async signal => {
      const redaction = createProviderRedactionLease({ values: [] });
      try {
        const subject = scopeConnectedAccountPurposeBindingLease({
          lease: bindingLease, subjectId: bindingLease.subjectId,
          uses: [{ purpose, materialization }], registerRedaction: redaction.add,
          ...(input.parentSessionId ? {
            parentSessionId: input.parentSessionId, modelSourceSessionId: input.parentSessionId,
          } : {}),
        });
        const material = await input.requestAuth.lookupRequestAuth({ subject, purpose, signal });
        const [primary, ...additionalCredentials] = Object.entries(material.headers).map(([name, value]) =>
          ({ kind: 'httpHeader' as const, name, value }));
        if (!primary) {
          redaction.close();
          return null;
        }
        const poolAccountId = input.replayOwnedPoolRefusals && material.credentialContext.group
          ? material.credentialContext.account.accountId : undefined;
        let attribution: ProviderRequestAuthAttribution | undefined;
        return {
          poolAccountId,
          onSend: () => { attribution = input.requestAuth.beginProviderRequest?.(subject, input.runId); },
          credential: { ...primary, additionalCredentials },
          redact: redaction.redact,
          containsSensitiveValue: redaction.containsSensitiveValue,
          createStreamingSanitizer: redaction.createStreamingSanitizer,
          close: redaction.close,
          queryParameters: projectRequestAuthQueryParameters(materialization, material.facts),
          onResponse: async (response, requestSignal) => {
            if (response.status >= 200 && response.status < 300) {
              await attribution?.onSuccess(requestSignal);
              return undefined;
            }
            const limit = await readProviderLimitFailure(response);
            if (limit) {
              const outcome = await input.requestAuth.reportQuotaFailure({ subject, signal: requestSignal,
                request: { credentialContext: material.credentialContext, normalizedFailure: limit } });
              if (outcome.accountExhausted) return { exhaustedAccountId: material.credentialContext.account.accountId };
              return undefined;
            }
            if (response.status !== 401) {
              if (response.status !== 403) return undefined;
              let data: unknown;
              try { data = JSON.parse(await response.readBody()); } catch { return undefined; }
              if (!explicitlyRejectsCredential(data)) return undefined;
            }
            // Recover through the current lease's owner for the next explicit turn.
            await input.requestAuth.refreshAfterAuthFailure({
              subject,
              signal: requestSignal,
              request: {
                credentialContext: material.credentialContext,
                normalizedFailure: {
                  class: 'authentication',
                  evidence: { httpStatus: response.status, limitCategory: 'auth_invalid', quotaScope: 'unknown',
                    evidenceSource: { kind: 'structured' } },
                },
              },
            }, 'provider_request', attribution);
            return undefined;
          },
        };
      } catch (error) {
        redaction.close();
        throw error;
      }
    },
  });
}
