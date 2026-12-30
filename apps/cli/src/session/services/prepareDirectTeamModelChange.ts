import { randomUUID } from 'node:crypto';

import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionSignedAuthenticationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionAccountMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
  prepareSessionDirectTeamModelAuthorizationV1,
  prepareSessionDirectTeamModelCommitV1,
  type SessionDirectTeamModelCommitV1,
} from '@happier-dev/protocol/sessions/creation/sessionDirectTeamModelGrantV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';

import axios from '@/api/client/credentialAxios';
import { isSessionDataKeyNamedByOwner } from '@/api/client/openSessionDataEncryptionKey';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { mintExternalActionExecutionAuthorization } from '@/api/externalActionAuthorizationHttp';
import { createSessionDataKeyCipher, getRandomBytes } from '@/api/encryption';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { decodeJwtPayload, readAccountIdFromToken, readCredentialEpochFromToken } from '@/cloud/decodeJwtPayload';
import { createRequesterTeamCredentialDirectMaterialClient } from '@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient';
import type { StoredCredentials } from '@/persistence';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';

import type { ResolveSessionTransportContextResult } from './resolveSessionTransportContext';

type Session = Extract<ResolveSessionTransportContextResult, { ok: true }>;
type TeamBindings = Parameters<typeof prepareSessionDirectTeamModelCommitV1>[0]['teamCredentialBindings'];

export async function prepareDirectTeamModelChange(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  homeIdentityId?: string | null;
  session: Session;
  machineId: string;
  selection: TeamCredentialProviderModelSelectionV1;
  teamCredentialBindings: TeamBindings;
  context?: ActionExecutorContext;
  resolveAuthorizationHeaders?: (request: Readonly<{ method: 'POST'; path: string; body: unknown }>) =>
    Readonly<Record<string, string>> | null;
}>) {
  const { credentials, session, machineId, selection, context } = params;
  const { sessionId, accountEncryptionCurrentness } = session;
  const token = credentials.token;
  const accountId = readAccountIdFromToken(token);
  const external = context?.externalActionExecutionAuthorization;
  const isExternal = Boolean(params.resolveAuthorizationHeaders);
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  const accountMode = accountEncryptionCurrentness.mode;
  const material = accountMode === 'e2ee' ? resolveCliAccountScopedCryptoMaterial(credentials, 'read') : null;
  const signal = context?.signal;
  const assertCurrent = () => signal?.throwIfAborted();
  const refuse = (code: string) => createActionExecuteFailureError({ ok: false, errorCode: code, error: code });

  let authorization;
  if (isExternal) {
    if (!external?.binding.sessionDirectTeamModelNeedsGrant) return undefined;
    const binding = external.binding;
    if (binding.actionId !== SESSION_MODEL_SET_ACTION_ID_V1 || binding.target.kind !== 'session'
      || binding.target.sessionId !== sessionId || binding.machineId !== machineId
      || binding.accountId !== accountId || !sameStrictJsonValue(binding.sessionDirectTeamModel, selection)) {
      throw refuse('admission_unavailable');
    }
    authorization = external;
  } else {
    const provenance = readAuthTokenProvenance(decodeJwtPayload(token), { allowLegacyHome: false })?.provenance;
    const authentication = ExternalActionSignedAuthenticationV1Schema.safeParse({
      kind: provenance?.kind, tokenEpoch: readCredentialEpochFromToken(token),
      ...(provenance && 'evidence' in provenance ? { evidence: provenance.evidence } : {}),
    });
    if (!accountId || !authentication.success) return undefined;
    const homeIdentityId = params.homeIdentityId ?? await resolveServerProfileHomeIdentityId(params.serverId);
    if (!homeIdentityId) return undefined;
    if (accountMode === 'e2ee' && !material) throw refuse('content_unavailable');
    const prepared = prepareSessionDirectTeamModelAuthorizationV1({
      serverIdentityId: homeIdentityId, accountId, authentication: authentication.data, requestId: randomUUID(),
      sessionId, machineId, selection,
      crypto: material ? { material: projectExternalActionAccountMaterialV2(material), writePolicy: admitAccountWritePolicy({
        mode: accountMode, accountScopedWriteV2At: accountEncryptionCurrentness.accountScopedWriteV2At ?? null,
      }), randomBytes: getRandomBytes } : null,
    });
    const admitted = await mintExternalActionExecutionAuthorization({
      actionId: SESSION_MODEL_SET_ACTION_ID_V1, envelope: prepared.request.envelope, machineId,
      serverHttpBaseUrl, pat: token, signal,
      ...(context?.authority === 'account_automation' ? { authorityCeiling: context.authority } : {}),
    });
    if (!admitted.ok) {
      const { code, ...failure } = admitted;
      throw createActionExecuteFailureError({ ...failure, errorCode: code, error: code });
    }
    if (!prepared.matches(admitted.authorization)) throw refuse('admission_unavailable');
    authorization = admitted.authorization;
    if (!authorization.binding.sessionDirectTeamModelNeedsGrant) return undefined;
  }
  if (authorization.binding.accountEncryptionMode !== accountMode) throw refuse('admission_unavailable');
  if (accountMode === 'e2ee' && !material) throw refuse('content_unavailable');
  if (session.mode === 'e2ee' && (session.ctx.encryptionVariant !== 'dataKey' || !await isSessionDataKeyNamedByOwner({
    credential: credentials, session: session.rawSession, sessionId, dataKey: session.ctx.encryptionKey,
  }))) throw refuse('content_unavailable');
  const sessionCipher = session.mode === 'e2ee' ? createSessionDataKeyCipher(session.ctx.encryptionKey) : null;

  const authenticate = (path: string, body: unknown, proofHeaders: Readonly<Record<string, string>>) => {
    const authenticated = params.resolveAuthorizationHeaders
      ? params.resolveAuthorizationHeaders({ method: 'POST', path, body }) : { Authorization: `Bearer ${token}` };
    return authenticated ? { ...authenticated, ...proofHeaders } : null;
  };
  let commit: ReturnType<typeof prepareSessionDirectTeamModelCommitV1> | undefined;
  const commitModel: SessionDirectTeamModelCommitV1 = async patch => {
    commit ??= prepareSessionDirectTeamModelCommitV1({
      authorization, sessionId, sessionCipher, teamCredentialBindings: params.teamCredentialBindings, randomBytes: getRandomBytes, assertCurrent,
      async request(path, body, proofHeaders) {
        const headers = authenticate(path, body, proofHeaders);
        if (!headers) throw refuse('auth_unavailable');
        const result = await axios.post<unknown>(`${serverHttpBaseUrl}${path}`, body, {
          headers: { ...headers, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() }, signal, validateStatus: () => true,
        });
        return { status: result.status, body: result.data };
      },
      async open(proofHeaders) {
        const client = createRequesterTeamCredentialDirectMaterialClient({
          credentials, serverHttpBaseUrl, readAccountEncryptionMode: async () => accountMode,
          resolveSessionRequestHeaders: async ({ path, body }) => authenticate(path, body, proofHeaders),
        });
        return await client.open({ teamId: selection.teamId, resourceId: selection.resourceId,
          consumer: { kind: 'session', sessionId }, slot: { kind: 'provider_model' }, signal });
      },
    });
    return await (await commit)(patch);
  };

  return commitModel;
}
