import { PluginError } from '@happier-dev/plugin-sdk';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';

import { fetchAccountEncryptionCurrentnessFromServer } from '@/api/client/accountEncryptionCurrentness';
import { readRequesterTokenAccountKvCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import type { PluginSessionsInventoryParams } from './pluginSessionsInventory';

type TokenSessionReadPorts = Pick<PluginSessionsInventoryParams,
  'readCredentials' | 'fetchById' | 'fetchPage' | 'fetchByIds' | 'readAccountEncryptionCurrentness'> & Readonly<{
  serverUrl: string;
}>;

const unavailable = () => new PluginError({
  code: 'plugin_session_service_unavailable', message: 'This Session capability is unavailable to an API token',
});

/**
 * An API-token root has no Account credential. Its exact Session read is the signed child the root's
 * own HTTP projection already authorizes (Home admits it for the declared Session operand under the
 * token's captured ceiling); list, watch and every other read stay unavailable. The execution token
 * is never a bearer, and content opens only with the material the token itself unlocked.
 */
export function createPluginTokenSessionReadPorts(
  authorization: ExternalActionExecutionAuthorizationV1 | undefined,
  signal?: AbortSignal,
): TokenSessionReadPorts | null {
  const http = authorization?.requesterHttpProjection;
  const projection = authorization?.requesterAccountProjection;
  if (!authorization || !http || !projection || !('credentialId' in authorization.binding)) return null;
  const effectActionId = authorization.binding.actionId;
  const sign = async (method: 'GET', path: string, readSignal?: AbortSignal) => {
    const headers = await http.createRequestHeaders({ effectActionId, method, path,
      ...((readSignal ?? signal) ? { signal: (readSignal ?? signal)! } : {}) });
    if (!headers) throw new PluginError({ code: 'plugin_sessions_not_authenticated', message: 'Session inventory authentication failed' });
    return headers;
  };
  return {
    serverUrl: http.serverHttpBaseUrl,
    readCredentials: async () => {
      if (!await projection.isCurrent()) return null;
      return readRequesterTokenAccountKvCredentials(authorization) ?? null;
    },
    fetchById: async ({ token, sessionId, serverFeaturesSnapshot, signal: readSignal }) => await fetchSessionById({
      token, sessionId, reason: 'session-query', serverUrl: http.serverHttpBaseUrl,
      ...(readSignal ? { signal: readSignal } : {}),
      ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
      resolveAuthorizationHeaders: ({ method, path }) => sign(method, path, readSignal),
    }),
    readAccountEncryptionCurrentness: async credentials => await fetchAccountEncryptionCurrentnessFromServer({
      token: credentials.token, credentials, serverBaseUrl: http.serverHttpBaseUrl,
      authorizationHeaders: await sign('GET', ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1),
      ...(signal ? { signal } : {}),
    }),
    fetchPage: async () => { throw unavailable(); },
    fetchByIds: async () => { throw unavailable(); },
  };
}
