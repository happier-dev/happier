import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { SessionFollowGuestSourceKeyRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import { SessionFollowSourcesErrorResponseSchema } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import axios from '@/api/client/credentialAxios';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { SESSION_FOLLOW_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { SessionFollowSourceKeyPreparationResultV1, SessionFollowSourceKeyPreparationWaitingCauseV1 } from '@happier-dev/protocol';

import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import type { ExternalActionMachineRequestSigningKey } from '@/api/externalActionExecutionAuthorization';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import { isSessionDataKeyNamedByOwner, openSessionDataEncryptionKey, sessionDataKeyAgreesWithServedOwnerMetadata } from '@/api/client/openSessionDataEncryptionKey';
import { resolveSessionOwningMachineId } from '@/session/services/resolveSessionOwningMachine';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { isAuthenticationStatus, readHttpStatus } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { isOriginalOwnAccountActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionProjection';

import { prepareSessionFollowSourceKey } from './prepareSessionFollowSourceKey';

/** The shared Session transport adapter wraps Account currentness failures; the HTTP status stays on the cause chain. */
function readCauseChainHttpStatus(error: unknown): number | null {
  const seen = new Set<unknown>();
  for (let current = error; current && typeof current === 'object' && !seen.has(current);
    current = (current as { cause?: unknown }).cause) {
    seen.add(current);
    const status = readHttpStatus(current);
    if (status !== null) return status;
  }
  return null;
}

export type SessionFollowSourceKeyPreparationAfterSet = (input: Readonly<{
  sourceSessionId: string;
  destinationSessionId: string;
  /** Exact existing Pending/materialized input; private witnesses stay server-side. */
  localInputId?: string;
  context: ActionExecutorContext;
  signal?: AbortSignal;
}>) => Promise<SessionFollowSourceKeyPreparationResultV1>;

/**
 * Binds the shared post-commit context-relation preparation leaf to one authenticated
 * Account/Home runtime. The public edge mutation remains committed when this
 * optional preparation cannot run; the family adapter projects that partial
 * completion as an explicit waiting result.
 */
export function createSessionFollowSourceKeyPreparationAfterSet(input: Readonly<{
  credentials: StoredCredentials;
  effectActionId?: typeof SESSION_FOLLOW_SET_ACTION_ID_V1 | 'session.manager.set' | 'session.spawn_new';
  serverHttpBaseUrl?: string;
  serverIdentityId?: string;
  resolveServerFeaturesSnapshot?: () =>
    | CliServerFeaturesSnapshot
    | undefined
    | Promise<CliServerFeaturesSnapshot | undefined>;
  externalActionMachineRequestPrivateKey?: ExternalActionMachineRequestSigningKey;
  externalActionMachineInstallationId?: string;
}>): SessionFollowSourceKeyPreparationAfterSet {
  const serverHttpBaseUrl = normalizeServerHttpBaseUrl(input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl());
  const effectActionId = input.effectActionId ?? SESSION_FOLLOW_SET_ACTION_ID_V1;

  return async ({ sourceSessionId, destinationSessionId, localInputId, context, signal }) => await runWithServerHttpBaseUrl(
    serverHttpBaseUrl,
    async () => {
      // Active-Home Action composition enriches the invocation context from
      // the authenticated feature snapshot. Reuse that identity when the
      // constructor was created before the snapshot was available; fixed-Home
      // executors still retain their explicitly bound identity as authority.
      const homeServerIdentityId = input.serverIdentityId ?? context.serverIdentityId;
      const authorization = context.externalActionExecutionAuthorization;
      const guestRelation = effectActionId === 'session.manager.set' ? 'manager'
        : effectActionId === SESSION_FOLLOW_SET_ACTION_ID_V1 && localInputId === undefined ? 'follower' : undefined;
      const credentialAccountId = guestRelation ? readAccountIdFromToken(input.credentials.token) : null;
      const requesterAccountId = guestRelation ? authorization?.binding.accountId ?? credentialAccountId : null;
      const otherRequester = authorization !== undefined && guestRelation !== undefined && requesterAccountId !== credentialAccountId;
      const carriedRequester = otherRequester ? readRequesterAccountActionTransportContext(authorization) : null;
      const carriedCredentials = carriedRequester && readAccountIdFromToken(carriedRequester.credentials.token) === requesterAccountId
        && normalizeServerHttpBaseUrl(carriedRequester.serverHttpBaseUrl) === serverHttpBaseUrl ? carriedRequester.credentials : null;
      if (otherRequester && !carriedCredentials) {
        return { kind: 'waiting', reason: 'source_key_unavailable', cause: 'credentials_unavailable' };
      }
      const credentials = carriedCredentials ?? input.credentials;
      const resolveAuthorizationHeaders = (request: Readonly<{
        method: 'GET' | 'POST' | 'PUT';
        path: string;
        body?: unknown;
      }>): Readonly<Record<string, string>> => {
        const resolved = resolveExternalActionServerRequestHeaders({
          context,
          effectActionId,
          method: request.method,
          path: request.path,
          ...(request.body === undefined ? {} : { body: request.body }),
          daemonToken: input.credentials.token,
          ...(homeServerIdentityId ? { serverIdentityId: homeServerIdentityId } : {}),
          ...(input.externalActionMachineRequestPrivateKey
            ? { privateKey: input.externalActionMachineRequestPrivateKey }
            : {}),
          ...(input.externalActionMachineInstallationId
            ? { installationId: input.externalActionMachineInstallationId }
            : {}),
        });
        return requireExternalActionHeaders(resolved);
      };
      const requestGuestSourceKey = async (request: SessionFollowGuestSourceKeyRequestV1): Promise<unknown> => {
        const headers = resolveAuthorizationHeaders(request);
        const url = `${serverHttpBaseUrl}${request.path}`;
        const options = { headers, ...(signal ? { signal } : {}) };
        try {
          const response = request.method === 'GET'
            ? await axios.get(url, options)
            : await axios.put(url, request.body, options);
          return response.data;
        } catch (error) {
          signal?.throwIfAborted();
          const status = readHttpStatus(error);
          if (status !== null && status >= 400 && status < 500 && status !== 401 && axios.isAxiosError<unknown>(error)) {
            const refusal = SessionFollowSourcesErrorResponseSchema.safeParse(error.response?.data);
            if (refusal.success) return refusal.data;
          }
          if (status === 404) return null;
          throw error;
        }
      };
      const transportFailed = (cause: 'source_transport_exception' | 'destination_transport_exception', error: unknown) => {
        signal?.throwIfAborted();
        // Keep the typed HTTP cause; never serialize messages, bodies, URLs,
        // request config, headers or arbitrary native error codes.
        const httpStatus = readCauseChainHttpStatus(error);
        try {
          logger.warnLocalFile('[Session Follow source-key preparation] Transport refused', {
            cause, httpStatus, errorCode: isAuthenticationStatus(httpStatus) ? 'not_authenticated' : 'transport_exception',
          });
        } catch { /* Diagnostics cannot change the committed relation's result. */ }
        return null;
      };

      let exceptionCause: SessionFollowSourceKeyPreparationWaitingCauseV1 = 'server_features_exception';
      try {
        const serverFeaturesSnapshot = await input.resolveServerFeaturesSnapshot?.();
        const [source, destination] = await Promise.all([
          resolveSessionTransportContext({ reason: 'follow-source-hydration',
            credentials,
            idOrPrefix: sourceSessionId,
            resolveAuthorizationHeaders,
            ...(signal ? { signal } : {}),
            ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
          }).catch(error => transportFailed('source_transport_exception', error)),
          resolveSessionTransportContext({ reason: 'follow-source-hydration',
            credentials,
            idOrPrefix: destinationSessionId,
            resolveAuthorizationHeaders,
            ...(signal ? { signal } : {}),
            ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
          }).catch(error => transportFailed('destination_transport_exception', error)),
        ]);
        if (!source) return { kind: 'waiting', reason: 'runner_unreachable', cause: 'source_transport_exception' };
        if (!destination) return { kind: 'waiting', reason: 'runner_unreachable', cause: 'destination_transport_exception' };
        if (!source.ok) return { kind: 'waiting', reason: 'source_key_unavailable', cause: 'source_transport_unavailable' };
        if (!destination.ok) return { kind: 'waiting', reason: 'runner_unreachable', cause: 'destination_transport_unavailable' };
        if (source.mode === 'plain') return { kind: 'not_needed' };
        // Cooperative Follow may transfer only the standalone Session DEK opened
        // from this Session's published envelope. The general transport resolver
        // deliberately retains released absent-envelope Account-key fallback for
        // ordinary Session reads; that compatibility key must never be exported
        // as source material to another runtime.
        exceptionCause = 'source_key_exception';
        const sourceDataEncryptionKey = openSessionDataEncryptionKey({
          credential: credentials,
          encryptedDataEncryptionKeyBase64: source.rawSession.dataEncryptionKey,
        });
        try {
          if (!homeServerIdentityId) {
            return { kind: 'waiting', reason: 'runner_unreachable', cause: 'home_identity_unavailable' };
          }

          exceptionCause = 'destination_machine_exception';
          const destinationMachine = resolveSessionOwningMachineId({
            credentials,
            rawSession: destination.rawSession,
            accountEncryptionMode: destination.accountEncryptionCurrentness.mode,
          });
          if (!destinationMachine.ok) {
            return { kind: 'waiting', reason: 'runner_unreachable', cause: 'destination_machine_unresolved' };
          }
          if (!destinationMachine.machineId) {
            return { kind: 'waiting', reason: 'runner_unreachable', cause: 'destination_machine_missing' };
          }

          const requester = authorization && effectActionId === 'session.spawn_new'
            && context.authority === 'present_user' && isOriginalOwnAccountActionCustody(authorization.binding)
            ? readRequesterAccountActionTransportContext(authorization)
            : null;
          // The Spawn root names the creating Machine. The admitted person's
          // own sign-in can use the existing exact Runner RPC, where Home
          // admits the committed relation and current destination.
          const requesterCredentials = requester?.credentials.token === input.credentials.token
            ? requester.credentials : undefined;
          const externalAction = !requesterCredentials && authorization
            && input.externalActionMachineInstallationId
            && input.externalActionMachineRequestPrivateKey
            ? {
                context,
                effectActionId,
                installationId: input.externalActionMachineInstallationId,
                privateKey: input.externalActionMachineRequestPrivateKey,
              }
            : undefined;

          exceptionCause = 'source_key_exception';
          const sourceKeyAgrees = sourceDataEncryptionKey && await sessionDataKeyAgreesWithServedOwnerMetadata({
            credential: credentials, session: source.rawSession, dataKey: sourceDataEncryptionKey,
            authoredBy: typeof source.rawSession.dataEncryptionKey === 'string' && readEncryptedDataKeyEnvelopeV1Base64Tag(source.rawSession.dataEncryptionKey) === ENCRYPTED_DATA_KEY_SELF_TAG ? 'account' : undefined,
          });

          exceptionCause = 'preparation_exception';
          return await prepareSessionFollowSourceKey({
            credentials: requesterCredentials ?? credentials,
            homeServerIdentityId,
            machineId: destinationMachine.machineId,
            sourceSessionId,
            destinationSessionId,
            ...(localInputId !== undefined ? { localInputId } : {}),
            sourceDataEncryptionKey: sourceKeyAgrees ? sourceDataEncryptionKey : null,
            serverUrl: serverHttpBaseUrl,
            ...(signal ? { signal } : {}),
            ...(externalAction ? { externalAction } : {}),
            ...(guestRelation && requesterAccountId ? { guest: {
              requesterAccountId,
              relation: guestRelation,
              sourceDataKey: sourceKeyAgrees && source.rawSession.ownerAccountId === requesterAccountId ? sourceDataEncryptionKey : null,
              openDestinationDataKey: async () => {
                if (destination.mode !== 'e2ee' || destination.ctx.encryptionVariant !== 'dataKey'
                  || !destination.rawSession.dataEncryptionKey || destination.rawSession.ownerAccountId !== requesterAccountId) return null;
                const dataKey = destination.ctx.encryptionKey;
                const bound = await isSessionDataKeyNamedByOwner({ credential: credentials,
                  session: destination.rawSession, sessionId: destinationSessionId, dataKey });
                return bound ? dataKey.slice() : null;
              },
              request: requestGuestSourceKey,
            } } : {}),
          });
        } finally {
          // Preparation finishes encoding or sealing before returning. Clear only
          // this sender's opened Session key.
          sourceDataEncryptionKey?.fill(0);
        }
      } catch {
        signal?.throwIfAborted();
        return { kind: 'waiting', reason: 'runner_unreachable', cause: exceptionCause };
      }
    },
  );
}
