import axios from '@/api/client/credentialAxios';
import type { ConnectedAccountActionOperationRequestHeaders } from '@happier-dev/protocol/connect/connectedAccountInvocationPurposeBinding';
import { type AxiosResponse } from 'axios';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { createAnswerReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { TeamCredentialDirectMaterialMineResponseV1Schema, TeamCredentialDirectMaterialPreparationResponseV1Schema, TeamCredentialDirectMaterialUpsertRequestV1Schema, TeamCredentialDirectMaterialUpsertResponseV1Schema, TeamCredentialDirectMaterialWithdrawRequestV1Schema, TeamCredentialDirectMaterialWithdrawResponseV1Schema, TeamCredentialDirectMaterialOpenRequestV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TeamCredentialDirectMaterialCensusOutputV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialCensusV1';
import type { TeamCredentialDirectMaterialWithdrawRequestV1, TeamCredentialDirectMaterialUpsertRequestV1, TeamCredentialDirectMaterialOpenRequestV1 } from '@happier-dev/protocol/teams';
import { TeamCredentialResourceErrorV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { TeamCredentialDirectMaterialHttpContractError } from './teamCredentialDirectMaterialContractError';
import { teamCredentialDirectMaterialPathV1, TeamCredentialNativeBindingReadRequestV1Schema, TeamCredentialNativeBindingReadResponseV1Schema,
  type TeamCredentialDirectMaterialMineResponseV1, type TeamCredentialNativeBindingReadRequestV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';

export { TeamCredentialDirectMaterialHttpContractError } from './teamCredentialDirectMaterialContractError';

export class TeamCredentialDirectMaterialHttpTransportError extends Error {
  constructor() {
    super('team_credential_direct_material_transport_unavailable');
    this.name = 'TeamCredentialDirectMaterialHttpTransportError';
  }
}

function materialTransportFailure(error: unknown, phase: 'providers.team_credential.direct_material_read' | 'providers.team_credential.native_binding_read') {
  logger.warnLocalFile('[team-credential-material] Home transport unavailable', projectActionFailureCauseV1(error, phase));
  return new TeamCredentialDirectMaterialHttpTransportError();
}

function route(params: Readonly<{ serverUrl?: string; teamId: string | null; resourceId: string }>): string {
  const base = (params.serverUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  return `${base}${teamCredentialDirectMaterialPathV1(params)}`;
}

function config(token: string, signal?: AbortSignal) {
  return {
    headers: { Authorization: `Bearer ${token}` },
    ...(signal ? { signal } : {}),
  };
}

/** Existing requester HTTP projection required by finite operation consumers. */
export type TeamCredentialOperationRequestHeaders = ConnectedAccountActionOperationRequestHeaders;

export async function fetchTeamCredentialDirectMaterial(params: Readonly<{
  token: string;
  serverUrl?: string;
  teamId: string | null;
  resourceId: string;
  request: TeamCredentialDirectMaterialOpenRequestV1;
  resolvePlatformOperationRequestHeaders?: TeamCredentialOperationRequestHeaders;
  resolveSessionRequestHeaders?: TeamCredentialOperationRequestHeaders;
  signal?: AbortSignal;
}>): Promise<TeamCredentialDirectMaterialMineResponseV1 | {
  status: 'operation_error';
  error: ReturnType<typeof TeamCredentialResourceErrorV1Schema.parse>;
}> {
  const request = TeamCredentialDirectMaterialOpenRequestV1Schema.safeParse(params.request);
  if (!request.success) throw new TeamCredentialDirectMaterialHttpContractError();
  const url = route(params);
  const consumer = request.data.consumer;
  const requiresSignedOperation = consumer.kind === 'platform_operation' || consumer.kind === 'action_operation';
  const sessionHeaders = consumer.kind === 'session' ? params.resolveSessionRequestHeaders : undefined;
  const resolveHeaders = requiresSignedOperation ? params.resolvePlatformOperationRequestHeaders : sessionHeaders;
  const operationHeaders = await resolveHeaders?.({ method: 'POST', path: new URL(url).pathname,
    body: request.data, ...(params.signal ? { signal: params.signal } : {}) });
  if ((requiresSignedOperation || sessionHeaders) && !operationHeaders)
    return { status: 'unavailable' as const, reason: 'access_removed' as const };
  let response: AxiosResponse<unknown>;
  try {
    response = await axios.post(url, request.data, {
      ...config(params.token, params.signal),
      ...(operationHeaders ? { headers: operationHeaders } : {}),
      validateStatus: () => true,
    });
  } catch (error) {
    params.signal?.throwIfAborted();
    throw materialTransportFailure(error, 'providers.team_credential.direct_material_read');
  }
  if (response.status < 200 || response.status >= 300) {
    const error = TeamCredentialResourceErrorV1Schema.safeParse(response.data);
    if (!error.success) throw new TeamCredentialDirectMaterialHttpContractError();
    return {
      status: 'operation_error' as const,
      error: error.data,
    };
  }
  const result = TeamCredentialDirectMaterialMineResponseV1Schema.safeParse(response.data);
  if (!result.success) throw new TeamCredentialDirectMaterialHttpContractError();
  return result.data;
}

/** Exact installed-guest private arm; no direct-material or catalog fallback. */
export async function fetchTeamCredentialNativeBinding(params: Readonly<{
  token: string; serverUrl?: string; request: TeamCredentialNativeBindingReadRequestV1; signal?: AbortSignal;
}>) {
  params.signal?.throwIfAborted();
  const request = TeamCredentialNativeBindingReadRequestV1Schema.safeParse(params.request);
  if (!request.success) throw new TeamCredentialDirectMaterialHttpContractError();
  let response: AxiosResponse<unknown>;
  try {
    response = await axios.post(route({ ...params, teamId: request.data.teamId, resourceId: request.data.resourceId }), request.data, {
      ...config(params.token, params.signal), validateStatus: () => true,
    });
  } catch (error) {
    params.signal?.throwIfAborted();
    throw materialTransportFailure(error, 'providers.team_credential.native_binding_read');
  }
  params.signal?.throwIfAborted();
  if (response.status < 200 || response.status >= 300) {
    logger.warnLocalFile('[team-native-binding] Home refused the installed binding read', {
      phase: 'providers.team_credential.native_binding_read', httpStatus: response.status,
    });
    return { status: 'unavailable', reason: 'binding_unavailable' } as const;
  }
  const result = TeamCredentialNativeBindingReadResponseV1Schema.safeParse(response.data);
  if (!result.success) throw new TeamCredentialDirectMaterialHttpContractError();
  return result.data;
}

export async function fetchTeamCredentialDirectMaterialPreparation(params: Readonly<{
  token: string;
  serverUrl?: string;
  teamId: string | null;
  resourceId: string;
  sourceMemberKey: string;
  cursor?: string;
  signal?: AbortSignal;
}>) {
  const query = new URLSearchParams({ view: 'preparation', sourceMemberKey: params.sourceMemberKey });
  if (params.cursor) query.set('cursor', params.cursor);
  const response = await axios.get(`${route(params)}?${query.toString()}`, config(params.token, params.signal));
  const result = createAnswerReadSchema(TeamCredentialDirectMaterialPreparationResponseV1Schema).safeParse(response.data);
  if (!result.success) throw new TeamCredentialDirectMaterialHttpContractError();
  return result.data;
}

export async function fetchTeamCredentialDirectMaterialCensus(params: Readonly<{
  token: string;
  serverUrl?: string;
  teamId: string | null;
  resourceId: string;
  cursor?: string;
  signal?: AbortSignal;
}>) {
  const query = new URLSearchParams({ view: 'census' });
  if (params.cursor) query.set('cursor', params.cursor);
  const response = await axios.get(`${route(params)}?${query.toString()}`, config(params.token, params.signal));
  const result = TeamCredentialDirectMaterialCensusOutputV1Schema.safeParse(response.data);
  if (!result.success) throw new TeamCredentialDirectMaterialHttpContractError();
  return result.data;
}

export async function upsertTeamCredentialDirectMaterial(params: Readonly<{
  token: string;
  serverUrl?: string;
  teamId: string | null;
  resourceId: string;
  body: TeamCredentialDirectMaterialUpsertRequestV1;
  signal?: AbortSignal;
}>) {
  const body = TeamCredentialDirectMaterialUpsertRequestV1Schema.safeParse(params.body);
  if (!body.success) throw new TeamCredentialDirectMaterialHttpContractError();
  const response = await axios.put(route(params), body.data, {
    ...config(params.token, params.signal),
    validateStatus: () => true,
  });
  if (response.status < 200 || response.status >= 300) {
    const refusal = TeamCredentialResourceErrorV1Schema.safeParse(response.data);
    if (refusal.success) throw refusal.data;
    throw new TeamCredentialDirectMaterialHttpTransportError();
  }
  const result = TeamCredentialDirectMaterialUpsertResponseV1Schema.safeParse(response.data);
  if (!result.success) throw new TeamCredentialDirectMaterialHttpContractError();
  return result.data;
}

export async function withdrawTeamCredentialDirectMaterial(params: Readonly<{
  token: string;
  serverUrl?: string;
  teamId: string | null;
  resourceId: string;
  body: TeamCredentialDirectMaterialWithdrawRequestV1;
  signal?: AbortSignal;
}>) {
  const body = TeamCredentialDirectMaterialWithdrawRequestV1Schema.safeParse(params.body);
  if (!body.success) throw new TeamCredentialDirectMaterialHttpContractError();
  const response = await axios.delete(route(params), { ...config(params.token, params.signal), data: body.data });
  const result = TeamCredentialDirectMaterialWithdrawResponseV1Schema.safeParse(response.data);
  if (!result.success) throw new TeamCredentialDirectMaterialHttpContractError();
  return result.data;
}
