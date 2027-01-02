import type { ActionExecutorDeps, ProviderBrokerOpenRequestV1 } from '@happier-dev/protocol';
import { createAnswerReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { homeDomainActionOutputSchemaV1, bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import { TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceReadInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';

import axios from '@/api/client/credentialAxios';
import { openTeamCredentialProviderBroker } from '@/api/client/providerBrokerApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { addRestrictedSessionRuntimeCallProof } from '@/api/session/client/transport/restrictedSessionRuntimeCallProof';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { rethrowUnavailableRestrictedHomeRead } from '@/daemon/sessionEncryption/requesterCurrentness';
import { readWithdrawnInstalledSessionGrants } from '@/session/transport/http/restrictedSessionGrantRead';
import { fetchRestrictedSessionAttachDetail } from '@/session/transport/http/sessionsHttp';

import { readScopedSessionRequester, type StoppedScopedSession } from '../sessionRegistry';
import { readRestrictedSessionHttpAuthority } from './commitRestrictedDaemonSessionBirth';

type ScopedSessionHome = Readonly<{ token: string; serverId: string; serverHttpBaseUrl: string }>;

/** Signs this Machine's Home calls for a scoped Session with the start the Home signed. The Home checks each one as always. */
export async function readScopedSessionHomeAuthority(home: ScopedSessionHome, requester: StoppedScopedSession['scopedSessionRequester']) {
  const { start } = requester;
  const installation = readInstallationIdentityIfExistsSync();
  if (!start || !installation) return null;
  const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: start, serverId: home.serverId,
    serverIdentityId: requester.homeServerIdentityId, serverHttpBaseUrl: home.serverHttpBaseUrl, target: start.binding.target,
    installationId: installation.installationId, privateKey: installation.privateKey, rootAdmitted: true });
  const authority = authorization && readRestrictedSessionHttpAuthority(authorization, home.token);
  if (!authorization || !authority) return null;
  return { authorization, authority,
    async readWithdrawnDirectGrants(sessionId: string, resourceIds: ReadonlySet<string>, timeoutMs: number, signal?: AbortSignal) {
      try {
        return await readWithdrawnInstalledSessionGrants({
          sessionId, serverUrl: authority.projection.serverHttpBaseUrl, binding: authorization.binding,
          installationPrivateKey: installation.privateKey, authorizeRequest: request => authority.authorizeRequest(request, signal), signal,
        }, resourceIds, timeoutMs);
      } catch {
        signal?.throwIfAborted();
        return null;
      }
    },
  };
}

export function authorizeScopedSessionRuntimeCall(
  authority: NonNullable<ReturnType<typeof readRestrictedSessionHttpAuthority>>,
  sessionId: string,
  signal?: AbortSignal,
) {
  return authority.authorizeRequest({ method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sessionId) }, signal);
}

/** Lets this Machine make a scoped Session's own Home calls itself. Does nothing, and returns null, for other Sessions. */
export async function addScopedSessionHomeCallProof(home: ScopedSessionHome, sessionId: string,
  known?: StoppedScopedSession['scopedSessionRequester']) {
  const requester = known ?? await readScopedSessionRequester(sessionId);
  const signed = requester && await readScopedSessionHomeAuthority(home, requester);
  const proof = signed && await authorizeScopedSessionRuntimeCall(signed.authority, sessionId);
  if (!signed || !proof) return null;
  addRestrictedSessionRuntimeCallProof({ sessionId, serverUrl: home.serverHttpBaseUrl, token: home.token, proof });
  return signed;
}

/**
 * The Team model of a Session that came without its person's sign-in, read with the start their Home signed: what the
 * Home recorded for it, the Team's offer for that pick, and the broker open for that Session. Without a Session it is
 * the model confirmed for a Workflow's Agent step, offered and opened for the step's own Run.
 */
export function createScopedSessionTeamModelReads(input: Readonly<{
  authority: NonNullable<ReturnType<typeof readRestrictedSessionHttpAuthority>>; token: string; sessionId?: string;
}>) {
  const { authority, token, sessionId } = input;
  const serverUrl = authority.projection.serverHttpBaseUrl;
  const homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']> = async ({ actionId, input: asked, signal }) => {
    if (actionId !== TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1 || !asked || typeof asked !== 'object') {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    }
    const schema = 'teamIds' in asked ? TeamCredentialResourceDiscoverInputV1Schema : TeamCredentialResourceReadInputV1Schema;
    const offer = schema.safeParse({ ...asked, ...(sessionId === undefined ? {} : { sessionId }) });
    if (!offer.success) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    const { path, body } = bindHomeDomainActionHttpRequestV1(actionId, offer.data);
    const headers = await authority.authorizeRequest({ method: 'POST', path, body }, signal);
    if (!headers) return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
    const response = await axios.post<unknown>(`${serverUrl}${path}`, body, { headers, signal, maxRedirects: 0, validateStatus: () => true });
    return response.status >= 200 && response.status < 300
      ? createAnswerReadSchema(homeDomainActionOutputSchemaV1(actionId)).parse(response.data) : response.data;
  };
  return {
    homeDomainAction,
    brokerAuthority: {
      accountId: authority.projection.accountId,
      open: (request: ProviderBrokerOpenRequestV1, signal?: AbortSignal) => openTeamCredentialProviderBroker({
        token, serverBaseUrl: serverUrl,
        request: request.consumer.kind === 'execution_run' && sessionId !== undefined
          ? { ...request, consumer: { ...request.consumer, sessionId } } : request,
        signal, authorizeRequest: authority.authorizeRequest,
      }),
    },
    readRecorded: async (signal?: AbortSignal) => sessionId === undefined ? undefined : (await runWithServerHttpBaseUrl(serverUrl, () => fetchRestrictedSessionAttachDetail({
      token, sessionId, reason: 'session-control', signal,
      resolveAuthorizationHeaders: () => authority.authorizeRequest({ method: 'GET', path: `/v2/sessions/${encodeURIComponent(sessionId)}` }, signal),
    })).catch(error => {
      signal?.throwIfAborted();
      rethrowUnavailableRestrictedHomeRead(error);
      throw error;
    }))?.session.acceptedTeamCredentialBinding,
  };
}
