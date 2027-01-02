import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readHomeDomainActionErrorV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import type { CommunityIndexPublisherDestinationV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { AccountDirectoryLinkReadResponseV1Schema, buildAccountDirectoryLinkHttpPathV1, readMatchingDirectoryRequesterSubjectV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { classifyHomeDomainHttpMutationFailureV1, type HomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1, CommunityIndexPublisherCredentialV1Schema } from '@happier-dev/protocol/registries';
import { createCliAccountServiceSessionOwner } from '@/auth/accountService/cliAccountServiceSession';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createAccountServiceTransportFetch, fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { InvalidHomeProxyConfigurationError } from '@/utils/proxy/resolveProxyForUrl';

const refusal = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

/** Publishes with the selected service's purpose-bound credential; Home credentials never leave Home. */
export async function executeCliConnectedCommunityIndexPublisher(input: Readonly<{
  destination: CommunityIndexPublisherDestinationV1;
  request: HomeDomainHttpRequestV1;
  happyHomeDir: string;
  requesterAccountId: string | null | undefined;
  home: Readonly<{ endpoint: string; serverIdentityId?: string; token: string }>;
  signal?: AbortSignal;
}>): Promise<unknown> {
  // The installed Account's Directory session is not custody for another requester.
  if (!input.requesterAccountId || input.requesterAccountId !== readAccountIdFromToken(input.home.token)) return refusal('credential_scope_denied');
  const session = createCliAccountServiceSessionOwner({ happyHomeDir: input.happyHomeDir });
  const service = await session.readSelection();
  if (!service) return refusal('account_service_credentials_unavailable');
  if (service.endpoint !== input.destination.endpoint || service.serverIdentityId !== input.destination.serverIdentityId) {
    return refusal('account_service_selection_mismatch');
  }
  const credential = await session.readCredential(service);
  if (!credential) return refusal('account_service_credentials_unavailable');
  let listingDispatched = false;
  try {
    const custodySubjectId = readAccountIdFromToken(credential.token);
    if (custodySubjectId !== input.destination.accountId) return refusal('action_account_scope_changed');
    const subject = await readMatchingDirectoryRequesterSubjectV1({
      requesterAccountId: input.requesterAccountId,
      custodySubjectId,
      sameService: input.home.serverIdentityId === service.serverIdentityId,
      readLinkedSubject: async () => {
        const path = buildAccountDirectoryLinkHttpPathV1(service.serverIdentityId);
        const response = await fetchWithCredentialRedirectRefusal(`${input.home.endpoint.replace(/\/+$/u, '')}${path}`, {
          headers: { Authorization: `Bearer ${input.home.token}`, Accept: 'application/json' }, signal: input.signal,
        }, fetchWithConfiguredHomeTransport);
        if (response.status === 404) return null;
        if (!response.ok) throw readFailure(await response.json().catch(() => undefined), response.status);
        return AccountDirectoryLinkReadResponseV1Schema.parse(await response.json()).issuerSubjectId;
      },
    });
    if (!subject) return refusal('directory_identity_not_linked');
    const fetchAtService = createAccountServiceTransportFetch({ endpoint: service.endpoint });
    const mint = await fetchWithCredentialRedirectRefusal(`${service.endpoint}${COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1}`, {
      method: 'POST', headers: { Authorization: `Bearer ${credential.token}`, Accept: 'application/json' }, signal: input.signal,
    }, fetchAtService);
    const issued: unknown = await mint.json().catch(() => undefined);
    if (!mint.ok) return readFailure(issued, mint.status);
    const { token } = CommunityIndexPublisherCredentialV1Schema.parse(issued);
    if (input.signal?.aborted) return refusal('cancelled');
    // Only a write can have an uncertain outcome.
    listingDispatched = input.request.method !== 'GET';
    const response = await fetchWithCredentialRedirectRefusal(`${service.endpoint}${input.request.path}`, {
      method: input.request.method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(input.request.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(input.request.body === undefined ? {} : { body: JSON.stringify(input.request.body) }), signal: input.signal,
    }, fetchAtService);
    const result: unknown = await response.json().catch(() => undefined);
    return response.ok ? result : readFailure(result, response.status);
  } catch (error) {
    const failure = parseActionExecuteFailure(error);
    if (failure) return failure;
    if (error instanceof CredentialRequestRedirectError || error instanceof InvalidHomeProxyConfigurationError) return refusal(error.code);
    const cause = classifyHomeDomainHttpMutationFailureV1({ error, issued: listingDispatched, aborted: input.signal?.aborted === true });
    return cause === 'outcome_unknown'
      ? { ...refusal(cause), details: { category: 'transport_error' } }
      : refusal(cause === 'not_dispatched' ? 'server_unreachable' : cause);
  }
}

function readFailure(body: unknown, httpStatus: number): ActionExecuteFailure {
  const cause = readHomeDomainActionErrorV1(body);
  const errorCode = cause?.code ?? (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
    ? body.error : 'action_failed');
  return { ok: false, errorCode, error: errorCode, details: cause?.actionDetails ?? cause?.details ?? { httpStatus } };
}
